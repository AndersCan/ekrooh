import BareHost
import BareKit
import Darwin
import SafariServices
import os
import WebKit

/// Owns the full host lifecycle: the Bare worklet, the IPC channel, the host
/// plugin registry and the loopback page load. Mirror of `MainActivity.kt`.
final class BareRuntime {
  private var worklet: Worklet?
  private var ipc: IPC?
  private var coordinator: HostIpcCoordinator?
  private var handoffTask: Task<Void, Never>?
  private var probeTask: Task<Void, Never>?
  private var webAssetsPath = ""
  private var storagePath = ""
  private var cachePath = ""
  private var attached = false
  // The worklet is created in init but started after the dev server probe;
  // BareKit crashes on suspend/resume/terminate of a worklet never started.
  private var workletStarted = false
  private var terminated = false
  private var ready = true
  private let handoffURL: URL
  private var navigationDelegate: BareNavigationDelegate?

  /// Debug builds (CI) get a longer handoff window for slow cold simulator
  /// boots; release keeps 15s, matching the Android host. A timeout renders a
  /// visible message so UI tests can tell this stage from a blank page. Debug
  /// builds accept `-ekroohHandoffTimeoutSeconds N` to force the timeout path.
  #if DEBUG
  private static let handoffTimeout: TimeInterval =
    UserDefaults.standard.object(forKey: "ekroohHandoffTimeoutSeconds") != nil
    ? UserDefaults.standard.double(forKey: "ekroohHandoffTimeoutSeconds") : 45
  #else
  private static let handoffTimeout: TimeInterval = 15
  #endif

  #if DEBUG
  // With `npm run dev` running, the debug app loads the page from Vite and runs
  // its backend in dev mode. The page port must match scripts/dev.mjs; the
  // backend port is a free loopback port chosen per launch: every Simulator
  // shares the Mac's loopback, so a fixed port would be taken by the first one.
  private static let devServerHost = "127.0.0.1"
  private static let devServerPort = 5173
  private static let devServerURL = "http://\(devServerHost):\(devServerPort)"
  private static let fallbackBackendPort = 8082
  // Logged with `privacy: .public` so the CI job can print which page the app loaded.
  private static let log = Logger(subsystem: "com.example.vote", category: "dev")
  #endif

  init() {
    let documents =
      FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    var storageDir = documents.appendingPathComponent("bare", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: storageDir, withIntermediateDirectories: true
    )
    // The storage dir transiently holds handoff.json (origin + single-use
    // bootstrap nonce); resolve the handoff path up front so every
    // early-return path below has all stored properties initialized.
    self.handoffURL = storageDir.appendingPathComponent("handoff.json")

    // The storage dir holds handoff.json (a bootstrap nonce) and the p2p
    // corestore; keep the whole dir out of iCloud/iTunes backups. Failing here
    // is fatal to the security model — a backed-up credential can leave the
    // device, so abort attach rather than degrade silently.
    var backupValues = URLResourceValues()
    backupValues.isExcludedFromBackup = true
    do {
      try storageDir.setResourceValues(backupValues)
    } catch {
      BareHostLogger.log("Failed to exclude storage directory from backups")
      self.worklet = nil
      self.ipc = nil
      ready = false
      return
    }

    // Ephemeral cache dir: kept outside the durable storage dir so the worklet
    // can treat it as disposable (asset cache, photo spool, temp).
    let bareCacheDir = documents.appendingPathComponent("bare-cache", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: bareCacheDir, withIntermediateDirectories: true
    )
    // A previous run may have left a handoff file pointing at a dead ephemeral
    // port; remove it so polling never loads a stale origin.
    try? FileManager.default.removeItem(at: handoffURL)

    // The web app ships in the app bundle (Resources/WebAssets) and is served
    // by the worklet's loopback server; the storage dir transiently holds the
    // origin/bootstrap handoff file, deleted after the one-time page load.
    guard
      let webAssetsURL = Bundle.main.url(
        forResource: "WebAssets", withExtension: nil
      )
    else {
      fatalError("Missing WebAssets in the app bundle. Run \"npm run sync\" first.")
    }

    let configuration = Worklet.Configuration(
      memoryLimit: 128 << 20,
      assets: storageDir.appendingPathComponent("asset-cache").path
    )
    // The engine may fail to initialize (e.g. out of memory); degrade rather
    // than crash so the app stays alive without the worklet.
    guard let worklet = try? Worklet(configuration: configuration) else {
      BareHostLogger.log("Failed to initialize Bare worklet")
      self.worklet = nil
      self.ipc = nil
      ready = false
      return
    }
    self.worklet = worklet
    self.webAssetsPath = webAssetsURL.path
    self.storagePath = storageDir.path
    self.cachePath = bareCacheDir.path
  }

  /// Attaches the web layer once the WKWebView exists. The coordinator handles
  /// host capability queries and invokes; the page itself talks to the worklet
  /// over the loopback WebSocket socket. Also installs a navigation delegate
  /// that confines the WebView to the loopback origin.
  func attach(webView: WKWebView) {
    guard worklet != nil, attached == false, ready else { return }
    attached = true

    let navDelegate = BareNavigationDelegate()
    self.navigationDelegate = navDelegate
    webView.navigationDelegate = navDelegate

    #if DEBUG
    probeTask = Task { @MainActor in
      if Task.isCancelled { return }
      let answered = await Self.devServerAnswers()
      Self.log.notice("vote page source: \(answered ? "vite" : "bundled", privacy: .public)")
      if answered {
        startDev(webView: webView)
      } else {
        startBundled(webView: webView)
      }
    }
    #else
    startBundled(webView: webView)
    #endif
  }

  /// Starts the worklet, the IPC channel and the host plugin coordinator.
  /// Returns false (and leaves no worklet) when the IPC channel cannot start.
  private func startWorklet(_ arguments: [String]) -> Bool {
    guard let worklet else { return false }
    worklet.start(
      name: "main.core",
      ofType: "bundle",
      inBundle: .main,
      arguments: arguments
    )
    workletStarted = true
    do {
      self.ipc = try IPC(worklet: worklet)
    } catch {
      BareHostLogger.log("Failed to initialize Bare IPC")
      worklet.terminate()
      self.worklet = nil
      self.ipc = nil
      return false
    }
    guard let ipc else { return false }
    let hostPlugins = HostPluginRegistry()
    registerDefaultHostPlugins(hostPlugins)
    coordinator = HostIpcCoordinator(ipc: ipc, hostPlugins: hostPlugins)
    coordinator?.start()
    return true
  }

  private func startBundled(webView: WKWebView) {
    // On-device argv contract: [webAssets, storage, cache] (see
    // `resolveWorkletConfig()`). All three must be directories; a
    // missing/absent cache falls back to storage with a warning, so pass a
    // real cache dir to keep boots quiet.
    guard startWorklet([webAssetsPath, storagePath, cachePath]) else { return }
    waitForHandoffAndLoad(webView: webView)
  }

  #if DEBUG
  /// A port nothing listens on, from binding 127.0.0.1:0; nil when any step fails.
  private static func freeLoopbackPort() -> Int? {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    if fd < 0 { return nil }
    defer { close(fd) }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = 0
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    if bound != 0 { return nil }
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let named = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        getsockname(fd, $0, &length)
      }
    }
    if named != 0 { return nil }
    return Int(UInt16(bigEndian: address.sin_port))
  }

  private func startDev(webView: WKWebView) {
    let freePort = Self.freeLoopbackPort()
    if freePort == nil {
      Self.log.notice("no free loopback port, falling back to \(Self.fallbackBackendPort)")
    }
    let backendPort = freePort ?? Self.fallbackBackendPort
    Self.log.notice("dev backend port: \(backendPort, privacy: .public)")
    guard
      startWorklet([
        "webassets=\(webAssetsPath)", "storage=\(storagePath)", "cache=\(cachePath)",
        "mode=dev", "port=\(backendPort)", "origin=\(Self.devServerURL)",
      ])
    else { return }
    navigationDelegate?.policy.allowedHost = Self.devServerHost
    navigationDelegate?.policy.allowedPort = Self.devServerPort
    if let url = URL(string: "\(Self.devServerURL)/?backend=\(backendPort)") {
      webView.load(URLRequest(url: url))
    }
  }

  /// True when `npm run dev` answers on the dev server URL.
  private static func devServerAnswers() async -> Bool {
    guard let url = URL(string: "\(devServerURL)/@vite/client") else { return false }
    let configuration = URLSessionConfiguration.ephemeral
    // A refused connection fails at once; only an accepted but unanswered
    // request waits this long. On a loaded CI runner 10 s was not enough.
    configuration.timeoutIntervalForRequest = 30
    let session = URLSession(configuration: configuration)
    return await withCheckedContinuation { continuation in
      session.dataTask(with: url) { _, response, error in
        if let error {
          Self.log.notice("dev server probe failed: \(error.localizedDescription, privacy: .public)")
        }
        continuation.resume(
          returning: error == nil && (response as? HTTPURLResponse)?.statusCode == 200
        )
      }.resume()
    }
  }
  #endif

  /// Polls the worklet's `handoff.json` (written once the loopback server is
  /// up), injects the one-time bootstrap nonce + shell marker, then loads the
  /// page. The raw session token is never exposed to page JS — only the
  /// single-use nonce the page exchanges once via `POST /login`.
  private func waitForHandoffAndLoad(webView: WKWebView) {
    handoffTask = Task { @MainActor in
      let deadline = Date().addingTimeInterval(Self.handoffTimeout)
      var handoff: BareHandoff?
      while Date() < deadline && !Task.isCancelled {
        handoff = BareHandoff.consume(at: handoffURL)
        if handoff != nil { break }
        try? await Task.sleep(nanoseconds: 100_000_000)
      }
      guard !Task.isCancelled, let handoff else {
        BareHostLogger.log("Timed out waiting for worklet handoff")
        if !Task.isCancelled {
          webView.loadHTMLString(
            "<p>Worklet handoff timed out after \(Int(Self.handoffTimeout))s</p>",
            baseURL: nil
          )
        }
        return
      }
      // Confines the WebView to this loopback origin, injects the single-use
      // bootstrap for the first page only, and loads it.
      BareWebHost.load(
        handoff, in: webView, delegate: navigationDelegate ?? BareNavigationDelegate())
    }
  }

  /// Suspends the worklet when the app is backgrounded.
  func suspend() {
    if workletStarted { worklet?.suspend(linger: 0) }
  }

  /// Resumes the worklet when the app returns to the foreground.
  func resume() {
    if workletStarted { worklet?.resume() }
  }

  func terminate() {
    guard terminated == false else { return }
    terminated = true
    handoffTask?.cancel()
    handoffTask = nil
    probeTask?.cancel()
    probeTask = nil
    coordinator = nil
    // `close()` is asynchronous on the IPC actor; capture the reference so the
    // in-flight read loop observes the close instead of a torn-down channel.
    let ipcToClose = ipc
    Task { await ipcToClose?.close() }
    ipc = nil
    if workletStarted { worklet?.terminate() }
    worklet = nil
  }

  deinit {
    terminate()
  }
}

