/**
 * Main-thread side of the AI Web Worker. Requests are matched with answers by id.
 */
export function createAiClient(config) {
  const worker = new Worker('/js/aiWorker.js', { type: 'module' });
  let nextId = 1;
  const pending = new Map();

  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    if (data.error) p.reject(new Error(data.error)); else p.resolve(data.result);
  };
  worker.onerror = (e) => {
    const err = new Error(e.message || 'AI worker error');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };

  function call(type, payload) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, type, ...payload });
    });
  }

  call('init', { config }).catch(() => { /* reported on first real call */ });
  return {
    reveals: (levelId, view) => call('reveals', { levelId, view }),
    decide: (levelId, view) => call('decide', { levelId, view }),
    choose: (levelId, view) => call('choose', { levelId, view }),
    analyze: (levelId, view, budget, extra) => call('analyze', { levelId, view, budget, extra }),
    terminate: () => worker.terminate()
  };
}
