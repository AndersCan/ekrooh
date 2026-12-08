/**
 * Writes the starter Android reload failure files: report, logcat, screenshot. Device reads and writes are passed in.
 * @param {SaveArtifactsOptions} options
 */
export function saveArtifacts(options) {
  options.write('attach-log.txt', options.report);
  try {
    options.write('logcat.txt', options.readLogcat());
  } catch (error) {
    const reason = String(error.message).split('\n')[0];
    options.write('logcat.txt', `adb logcat failed: ${reason}\n`);
  }
  try {
    options.write('screen.png', options.readScreen());
  } catch {
    /* no screenshot: the other files still upload */
  }
}

/**
 * @typedef {object} SaveArtifactsOptions
 * @property {string} report the failure report, written as attach-log.txt
 * @property {() => string} readLogcat returns the unfiltered logcat
 * @property {() => Uint8Array} readScreen returns a PNG of the device
 * @property {(name: string, content: string | Uint8Array) => void} write writes one file
 */
