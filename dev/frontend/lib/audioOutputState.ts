/** Chromium reports a renderer failure just before suspending the context.
 * Preserve that distinction until the output starts running again.
 */
export function observeAudioOutput(context: AudioContext, report: (running: boolean, failed: boolean) => void) {
  let failed = false;
  const stateChanged = () => {
    const running = context.state === 'running';
    if (running) failed = false;
    report(running, failed);
  };
  const outputError = () => {
    failed = true;
    report(false, true);
  };
  context.addEventListener('statechange', stateChanged);
  context.addEventListener('error', outputError);
  stateChanged();
  return () => {
    context.removeEventListener('statechange', stateChanged);
    context.removeEventListener('error', outputError);
  };
}
