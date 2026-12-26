import { spawn } from 'node:child_process';

/** The program that opens a URL in the default browser. */
export function browserCommand(
  platform: NodeJS.Platform,
  url: string,
): { file: string; args: string[] } {
  if (platform === 'darwin') return { file: 'open', args: [url] };
  // not `cmd /c start`: cmd would split the URL at each `&`
  if (platform === 'win32') {
    return { file: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  }
  return { file: 'xdg-open', args: [url] };
}

/**
 * Starts the browser without a shell and leaves it running. False when
 * the program cannot be started; true does not prove a page opened.
 */
export function openBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const { file, args } = browserCommand(platform, url);
  return new Promise((resolve) => {
    try {
      const child = spawn(file, args, { detached: true, stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        // only now: unref'd earlier, Node could exit before the event
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
