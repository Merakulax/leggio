/**
 * Leggio – was das Regal über das Einlesen nebenbei zeigt (src/omr/queue.js): Auswahl, Stand je Stück, Leiste.
 */

import { said, tr } from '../i18n.js';
import { cancelQueued, isOpen, loadQueue } from '../omr/queue.js';

const stem = (name) => name.replace(/\.[^.]+$/, '');

/** Meldung, wenn ein Stück fertig oder gescheitert ist. */
export const doneText = (item) => (item.state === 'done' ? tr`„${stem(item.name)}“ ist eingelesen.`
  : item.state === 'look' ? tr`„${stem(item.name)}“ braucht dich zum Einlesen: ${said(item.say)}` : tr`„${stem(item.name)}“ ließ sich nicht einlesen: ${said(item.say)}`);

/** Stand eines Stücks in der Liste, kurz genug für seine Zeile im Regal. */
export const queueLabel = (item) => ({
  new: () => tr('wartet aufs Einlesen'), wait: () => tr('wartet aufs Einlesen'), read: () => (item.sheet ? tr`liest Seite ${item.sheet}` : tr('wird gelesen')),
  ready: () => tr('gleich fertig'), look: () => tr('braucht dich'), error: () => tr('nicht eingelesen'),
}[item.state]?.() || '');

/** Stücke zum Ankreuzen. @returns {{node:HTMLElement, chosen:() => object[]}} */
export function pickList(pieces) {
  const node = document.createElement('div');
  node.className = 'pick many';
  const boxes = pieces.map((p) => {
    const label = document.createElement('label'), box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true });
    label.append(box, Object.assign(document.createElement('span'), { textContent: p.name }));
    node.append(label);
    return box;
  });
  return { node, chosen: () => pieces.filter((_, i) => boxes[i].checked) };
}

/** Die Leiste über den Stücken: wie viele noch kommen, und „Abbrechen“. */
export function drawBar(host) {
  const list = loadQueue(), open = list.filter(isOpen), done = list.filter((i) => i.state === 'done').length;
  host.hidden = !open.length;
  if (!open.length) return;
  const all = open.length + done;
  host.querySelector('b').textContent = all === 1 ? tr('Leggio liest ein Stück ein.') : tr`Leggio liest ${all} Stücke ein, ${done} fertig.`;
  host.querySelector('i').style.width = `${(100 * done) / all}%`;
  host.querySelector('button').onclick = () => cancelQueued(open.map((i) => i.key)).then(() => drawBar(host));
}
