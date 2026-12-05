// A test's timeout fails it but leaves this loop running and its file alive, so given the test context it ends on t.signal
// It sleeps on setInterval, since a test holding setTimeout's clock waits here too
export async function until(condition, limit = 10000, settles = null, what = 'condition') {
  const deadline = typeof limit === 'number' ? Date.now() + limit : Infinity;
  let answer = null;
  settles?.then(
    (value) => { answer = value?.content ? value.content.map((c) => c.text).join('\n') : String(value); },
    (err) => { answer = String(err?.stack ?? err); },
  );
  for (;;) {
    const answered = answer;
    if (await condition()) return;
    if (answered !== null) throw new Error(`the call answered before the condition held: ${answered}`);
    if (Date.now() > deadline || limit.signal?.aborted) throw new Error(`${what} never held`);
    await new Promise((resolve) => { const timer = setInterval(() => { clearInterval(timer); resolve(); }, 25); });
  }
}

// A call a failing test leaves running holds the server into the next test, so the test's cleanup cancels it and awaits its end
export function cancelAtEnd(t, start) {
  const controller = new AbortController();
  const call = start(controller.signal);
  t.after(() => {
    controller.abort();
    return Promise.allSettled([call]);
  });
  return call;
}
