export function createControlIntake({ controlDir, configDir, watch, drain, reloadConfig, onError }) {
  let accepting = true;
  let handles = [];
  const gate = { accepting: () => accepting };

  function runDrain() {
    if (!accepting) return;
    try { drain(gate); } catch (error) { onError(error); }
  }

  return {
    get accepting() { return accepting; },
    get handles() { return [...handles]; },
    start() {
      if (!accepting || handles.length) return;
      handles = [
        watch(controlDir, runDrain),
        watch(configDir, (_event, name) => { if (accepting && name === 'config.json') reloadConfig(); }),
      ];
    },
    drain: runDrain,
    stop() {
      if (!accepting) return;
      accepting = false;
      const closing = handles;
      handles = [];
      for (const handle of closing) handle.close();
    },
  };
}
