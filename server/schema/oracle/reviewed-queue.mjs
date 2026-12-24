// The original server releases held work without a review. Send the exact displayed revision
// when exercising an explicit release, so a change between rendering and dispatch fails the check.
export async function reviewedQueue(client, threadId) {
  const stream = client.stream("orchestration.subscribeThread", { threadId, requestCompletionMarker: true });
  try {
    for (const end = Date.now() + 8000; Date.now() < end;) {
      const snapshot = stream.items.find((i) => i.kind === "snapshot");
      if (snapshot) {
        const { projection, snapshotSequence } = snapshot;
        const expectedHeldRunIds = projection.runs
          .filter((r) => r.status === "queued" && r.queueHeld)
          .sort((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal) || a.ordinal - b.ordinal)
          .map((r) => r.id);
        return { snapshotSequence, expectedHeldRunIds };
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Missing queue snapshot for " + threadId);
  } finally { client.interrupt(stream); }
}
