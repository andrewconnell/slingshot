import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * A directory of JSON files that stays private to the user: directories
 * are 0700, files 0600, and a file appears whole or not at all. Callers
 * pass only data they are willing to keep on disk; the archive never
 * adds credentials or error causes.
 */
export class Archive {
  constructor(private readonly dir: string) {}

  path(...parts: string[]): string {
    return join(this.dir, ...parts);
  }

  async writeJson(parts: string[], value: unknown): Promise<string> {
    const file = this.path(...parts);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}`;
    try {
      await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, {
        mode: 0o600,
      });
      await rename(tmp, file);
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
    return file;
  }

  /** The parsed file, or `null` when it does not exist. */
  async readJson(parts: string[]): Promise<unknown> {
    const file = this.path(...parts);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`${file} is not valid JSON.`);
    }
  }
}
