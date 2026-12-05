export class FileDraft {
  text = "";
  saved: string | undefined;
  conflict: string | undefined;
  missing = false;
  private revision = 0;
  private pending = 0;
  private writes: Promise<void> = Promise.resolve();

  private path: string | undefined;
  private request: (method: string, path: string, body?: unknown) => Promise<any>;
  private changed: () => void;

  constructor(path: string | undefined, request: (method: string, path: string, body?: unknown) => Promise<any>, changed: () => void) {
    this.path = path; this.request = request; this.changed = changed;
  }

  get dirty() { return this.saved !== undefined && this.text !== this.saved; }
  setText = (text: string) => { if (text === this.text) return; this.text = text; this.changed(); };

  load = async (force = false) => {
    if (!this.path || this.pending) return;
    const revision = ++this.revision;
    try {
      const text: string = await this.request("GET", `/files/${this.path}`);
      if (revision !== this.revision || this.pending) return;
      this.missing = false;
      if (this.dirty && !force) this.conflict = text === this.saved ? undefined : text;
      else { this.saved = text; this.text = text; this.conflict = undefined; }
    } catch {
      if (revision !== this.revision || this.pending) return;
      if (this.saved !== undefined) return;
      this.missing = true; this.saved = "";
    }
    this.changed();
  };

  private enqueue(write: () => Promise<void>) {
    this.pending++;
    this.revision++;
    const result = this.writes.then(write);
    this.writes = result.catch(() => {});
    return result.finally(() => {
      if (--this.pending === 0) void this.load();
    });
  }

  save = () => {
    const text = this.text;
    return this.enqueue(async () => {
      if (!this.path) return;
      await this.request("PUT", `/files/${this.path}`, text);
      this.saved = text; this.conflict = undefined; this.missing = false;
      this.changed();
    });
  };

  saveEdit = (edit: (text: string) => string) => {
    this.setText(edit(this.text));
    return this.enqueue(async () => {
      if (!this.path || this.saved === undefined) throw new Error("File has not loaded yet. Try again.");
      const disk: string = await this.request("GET", `/files/${this.path}`);
      if (disk !== this.saved) {
        this.conflict = disk; this.changed();
        throw new Error("This file changed on disk. Resolve the conflict before changing its model.");
      }
      const next = edit(disk);
      await this.request("PUT", `/files/${this.path}`, next);
      this.saved = next; this.conflict = undefined; this.missing = false;
      this.changed();
    });
  };

  reloadFromDisk = () => {
    if (this.conflict === undefined) return;
    this.saved = this.conflict; this.text = this.conflict; this.conflict = undefined; this.changed();
  };
  keepMine = () => {
    if (this.conflict === undefined) return;
    this.saved = this.conflict; this.conflict = undefined; this.changed();
  };
}
