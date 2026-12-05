export function completionSound(play: () => Promise<void>, now = () => performance.now()): (event: any) => void {
  let lastCompletion = -Infinity;
  return (event) => {
    if (event.type !== "session_state" || event.event !== "agent_settled" || event.completionSound !== true ||
        event.transition?.from !== "working" || event.transition?.to !== "unread") return;
    const at = now();
    const inBurst = at - lastCompletion < 1000;
    lastCompletion = at;
    if (!inBurst) void play().catch((error) => console.warn("Could not play completion sound", error));
  };
}
