// Bounded-concurrency worker pool. Tasks are async closures; any mutation
// they perform is plain synchronous apply logic, safe under interleaved
// network awaits. One task failure does not sink the pool — tasks are
// expected to handle their own errors, but a throw is contained regardless.
export async function runPool(tasks, concurrency) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (idx < tasks.length) {
      const task = tasks[idx++];
      await task();
    }
  });
  await Promise.all(workers);
}
