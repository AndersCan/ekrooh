/**
 * Writes the reload failure files: report, logcat, screenshot. Nothing happens without a dir.
 * @param {SaveArtifactsOptions} options
 */
export function saveArtifacts(options) {
  if (!options.dir) return;
  options.mkdir(options.dir);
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
 * @property {string | undefined} dir where the files go; nothing is saved when unset
 * @property {string} report the failure report, written as attach-log.txt
 * @property {() => string} readLogcat returns the unfiltered logcat
 * @property {() => Uint8Array} readScreen returns a PNG of the device
 * @property {(dir: string) => void} mkdir creates the directory
 * @property {(name: string, content: string | Uint8Array) => void} write writes one file in dir
 */
