import type { HttpRequest, RouteContext } from "./types.ts";

export async function eventsRoutes(
  request: HttpRequest,
  context: RouteContext<"eventsSince" | "latestEventId">,
): Promise<boolean> {
  const { req, res, url, pathname, method } = request;
  const { store, port, subscribers } = context;
  let match: RegExpExecArray | null;
  if (pathname === "/api/events" && method === "GET") {
    let cursor = Number(
      req.headers["last-event-id"] ||
        url.searchParams.get("lastEventId") ||
        store.latestEventId(),
    );
    if (!Number.isSafeInteger(cursor) || cursor < 0) cursor = 0;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 2000\n\n");
    subscribers.add(res);
    let ticks = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return;
      try {
        for (const event of store.eventsSince(cursor)) {
          res.write(
            `id: ${event.id}\nevent: update\ndata: ${JSON.stringify(event)}\n\n`,
          );
          cursor = event.id;
        }
        if (++ticks % 20 === 0) res.write(": heartbeat\n\n");
      } catch {
        res.end();
      }
    }, 500);
    res.on("close", () => {
      clearInterval(timer);
      subscribers.delete(res);
    });
    return true;
  }
  return false;
}
