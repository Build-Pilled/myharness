import assert from "node:assert/strict";
import { test } from "node:test";
import { FileDraft } from "../packages/app/src/file-draft.ts";
import { setTomlKey } from "../packages/shared/src/tomledit.ts";

const original = '# keep comments\nname = "Bot"\nmodel = "mock/old"\nthinking = "off"\n';
const model = (id: string) => (text: string) => setTomlKey(text, "model", id || undefined);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
function fixture() {
  let disk = original;
  const puts: string[] = [];
  let beforePut: (() => Promise<void>) | undefined;
  let beforeGet: (() => Promise<string>) | undefined;
  let fail = false;
  const f = new FileDraft("bots/bot/bot.toml", async (method, _path, body) => {
    if (method === "GET") return beforeGet ? beforeGet() : disk;
    puts.push(body as string);
    if (fail) throw new Error("write failed");
    disk = body as string;
    await f.load();
    await beforePut?.();
  }, () => {});
  return { f, puts, get disk() { return disk; }, set disk(v: string) { disk = v; },
    delayPut(fn: () => Promise<void>) { beforePut = fn; }, delayGet(fn: () => Promise<string>) { beforeGet = fn; },
    failPut() { fail = true; },
  };
}

test("model autosaves against the baseline, leaving unrelated draft edits and comments intact", async () => {
  const h = fixture(); await h.f.load();
  const dirty = setTomlKey(original, "name", "Unsaved name");
  h.f.setText(dirty);
  await h.f.saveEdit(model("mock/new"));
  assert.equal(h.disk, model("mock/new")(original));
  assert.equal(h.f.text, model("mock/new")(dirty));
  assert.equal(h.f.dirty, true);
  assert.equal(h.f.conflict, undefined);
  await h.f.load();
  assert.equal(h.f.conflict, undefined, "own files_changed must not become a conflict");
  await h.f.save();
  assert.equal(h.disk, model("mock/new")(dirty));
  assert.equal(h.f.dirty, false);
});

test("model-only change and Pi default are clean immediately after persistence", async () => {
  const h = fixture(); await h.f.load();
  await h.f.saveEdit(model("mock/new"));
  assert.equal(h.f.dirty, false);
  await h.f.saveEdit(model(""));
  assert.equal(h.disk.includes("model ="), false);
  assert.equal(h.f.dirty, false);
});

test("typing while a model write is in flight is not overwritten or saved", async () => {
  const h = fixture(); await h.f.load();
  const wait = deferred<void>(); h.delayPut(() => wait.promise);
  const pending = h.f.saveEdit(model("mock/new"));
  while (!h.puts.length) await Promise.resolve();
  h.f.setText(setTomlKey(h.f.text, "description", "Typed during request"));
  wait.resolve(); await pending;
  assert.equal(h.disk.includes("description"), false);
  assert.equal(h.f.text.includes("Typed during request"), true);
  assert.equal(h.f.dirty, true);
  assert.equal(h.f.conflict, undefined);
});

test("rapid model picks are ordered and a simultaneous Save cannot race them", async () => {
  const h = fixture(); await h.f.load();
  h.f.setText(setTomlKey(original, "name", "Draft"));
  await Promise.all([h.f.saveEdit(model("mock/first")), h.f.saveEdit(model("mock/last")), h.f.save()]);
  assert.equal(h.puts.length, 3);
  assert.equal(h.puts[0], model("mock/first")(original));
  assert.equal(h.puts[1], model("mock/last")(original));
  assert.equal(h.disk, model("mock/last")(setTomlKey(original, "name", "Draft")));
  assert.equal(h.f.dirty, false);
});

test("failed autosave retains the dirty selection for retry", async () => {
  const h = fixture(); await h.f.load(); h.failPut();
  await assert.rejects(h.f.saveEdit(model("mock/new")), /write failed/);
  assert.equal(h.f.saved, original);
  assert.equal(h.f.text, model("mock/new")(original));
  assert.equal(h.f.dirty, true);
  assert.equal(h.f.conflict, undefined);
});

test("real external edits are not overwritten and retain conflict controls", async () => {
  const h = fixture(); await h.f.load();
  h.f.setText(setTomlKey(original, "name", "Draft"));
  h.disk = setTomlKey(original, "description", "External");
  await assert.rejects(h.f.saveEdit(model("mock/new")), /changed on disk/);
  assert.equal(h.puts.length, 0);
  assert.equal(h.f.conflict, h.disk);
  h.f.keepMine(); assert.equal(h.f.conflict, undefined); assert.equal(h.f.saved, h.disk);
  await h.f.saveEdit(model("mock/new"));
  assert.equal(h.disk.includes("External"), true, "model-only write retains external baseline fields");
  assert.equal(h.f.dirty, true);
  h.disk = setTomlKey(h.disk, "name", "Other"); await h.f.load();
  h.f.reloadFromDisk(); assert.equal(h.f.text, h.disk); assert.equal(h.f.dirty, false);
});

test("GET started before autosave cannot publish a stale conflict or clobber the model", async () => {
  const h = fixture(); await h.f.load();
  const wait = deferred<string>(); h.delayGet(() => wait.promise);
  const load = h.f.load(); h.delayGet(() => Promise.resolve(h.disk));
  await h.f.saveEdit(model("mock/new"));
  wait.resolve(original); await load;
  assert.equal(h.f.saved, model("mock/new")(original));
  assert.equal(h.f.text, h.f.saved);
  assert.equal(h.f.conflict, undefined);
});

test("full Save also retains edits entered during the request", async () => {
  const h = fixture(); await h.f.load();
  h.f.setText(setTomlKey(original, "name", "Saved name"));
  const wait = deferred<void>(); h.delayPut(() => wait.promise);
  const pending = h.f.save(); while (!h.puts.length) await Promise.resolve();
  h.f.setText(setTomlKey(h.f.text, "description", "Still unsaved"));
  wait.resolve(); await pending;
  assert.equal(h.f.text.includes("Still unsaved"), true);
  assert.equal(h.disk.includes("Still unsaved"), false);
  assert.equal(h.f.dirty, true);
});

test("Save queued behind model autosave snapshots at the click, not after subsequent typing", async () => {
  const h = fixture(); await h.f.load();
  h.f.setText(setTomlKey(original, "name", "Save this"));
  const wait = deferred<void>(); h.delayPut(() => wait.promise);
  const autosave = h.f.saveEdit(model("mock/new"));
  while (!h.puts.length) await Promise.resolve();
  const clickedText = h.f.text;
  const save = h.f.save();
  h.f.setText(setTomlKey(h.f.text, "description", "Typed after Save"));
  wait.resolve(); await Promise.all([autosave, save]);
  assert.equal(h.disk, clickedText);
  assert.equal(h.f.text.includes("Typed after Save"), true);
  assert.equal(h.f.dirty, true);
  assert.equal(h.f.conflict, undefined);
});
