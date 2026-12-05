import { test } from "node:test";
import assert from "node:assert/strict";
import { subscribe } from "../packages/app/src/api.ts";

test("thread listeners share SSE without losing independent callbacks, error isolation or ref-counted cleanup", () => {
  const original = globalThis.EventSource;
  class Source {
    static all: Source[] = [];
    onmessage?: (m: { data: string }) => void;
    closed = false;
    constructor(_path: string) { Source.all.push(this); }
    close() { this.closed = true; }
  }
  globalThis.EventSource = Source as any;
  try {
    let calls = 0;
    const fn = () => { calls++; };
    const a = subscribe("/same/events", fn);
    const b = subscribe("/same/events", fn);
    const bad = subscribe("/same/events", () => { throw new Error("listener failed"); });
    const c = subscribe("/same/events", fn);
    assert.equal(Source.all.length, 1);
    Source.all[0].onmessage!({ data: '{"type":"outbound_changed"}' });
    assert.equal(calls, 3);
    a(); a(); assert.equal(Source.all[0].closed, false);
    b(); bad(); c(); assert.equal(Source.all[0].closed, true);
    const next = subscribe("/same/events", fn);
    a();
    const peer = subscribe("/same/events", fn);
    assert.equal(Source.all.length, 2);
    Source.all[1].onmessage!({ data: "not json" }); assert.equal(calls, 3);
    Source.all[1].onmessage!({ data: '{"type":"outbound_changed"}' }); assert.equal(calls, 5);
    next(); peer(); assert.equal(Source.all[1].closed, true);
  } finally { globalThis.EventSource = original; }
});
