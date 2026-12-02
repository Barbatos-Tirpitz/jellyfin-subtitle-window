'use strict';

const subtitle = document.getElementById('subtitle');
const hint = document.getElementById('hint');
const doneButton = document.getElementById('done');
let idleTimer;

function showCue(cue) {
  const runs = Array.isArray(cue.runs) ? cue.runs : [{ t: String(cue.text), i: 0, b: 0, u: 0, c: null }];
  const spans = runs.map((run) => {
    const span = document.createElement('span');
    span.textContent = run.t;
    if (run.i) span.style.fontStyle = 'italic';
    if (run.b) span.style.fontWeight = 'bold';
    if (run.u) span.style.textDecoration = 'underline';
    if (run.c) span.style.color = run.c;
    return span;
  });
  subtitle.replaceChildren(...spans);
}

window.overlay.onCue((cue) => {
  clearTimeout(idleTimer);
  showCue(cue);
  subtitle.style.fontFamily = cue.fontFamily;
  subtitle.style.fontSize = `${cue.fontSize}px`;
  subtitle.classList.add('visible');
  idleTimer = setTimeout(() => subtitle.classList.remove('visible'), 6000);
});

window.overlay.onClear(() => {
  clearTimeout(idleTimer);
  subtitle.classList.remove('visible');
});

window.overlay.onMoveMode((enabled) => {
  document.body.classList.toggle('moving', enabled);
  hint.hidden = !enabled;
});
doneButton.addEventListener('click', () => window.overlay.done());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.overlay.done();
});