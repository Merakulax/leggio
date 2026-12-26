/**
 * Leggio – einen einzelnen Takt setzen (OpenSheetMusicDisplay), als Bild für den Takt-Editor, wenn es keinen Druck gibt.
 * Anders als auf einer PDF ist hier nichts zu erkennen: Wo jede Note liegt, sagt der Satz selbst.
 */

import { measureAlone } from '../score/excerpt.js';
import { loadOsmd } from '../view/xmlview.js';

const S = 10; // Linienabstand in Pixeln bei Zoom 1

/**
 * @param {{autoBeam?:boolean}} [o]  autoBeam: Balken neu ziehen, auch wo die Datei keine nennt
 * @returns {Promise<(xml:string, mi:number) => {canvas:SVGElement, view:object, staves:object[], heads:object[]}>}
 */
export async function createEngraver({ autoBeam = false } = {}) {
  const lib = await loadOsmd(), host = document.createElement('div');
  host.className = 'one-bar';
  document.body.append(host);

  return function engrave(xml, mi) {
    host.replaceChildren();
    const osmd = new lib.OpenSheetMusicDisplay(host, {
      autoResize: false, backend: 'svg', drawTitle: false, drawSubtitle: false, drawComposer: false, drawCredits: false, drawPartNames: false,
      drawPartAbbreviations: false, drawMeasureNumbers: false, pageFormat: 'Endless', disableCursor: true, stretchLastSystemLine: false, autoBeam,
      autoGenerateMultipleRestMeasuresFromRestMeasures: false,
    });
    osmd.EngravingRules.VoiceSpacingMultiplierVexflow = 1.3; // etwas Luft zum Treffen
    osmd.load(measureAlone(xml, mi)); // bei Text sofort fertig
    osmd.Zoom = 1;
    osmd.render();
    const staves = [], heads = [], rows = osmd.GraphicSheet.MeasureList[0];
    let x0 = Infinity, x1 = 0;
    rows.forEach((m, staff) => {
      const p = m.PositionAndShape.AbsolutePosition, top = p.y * S;
      x0 = Math.min(x0, p.x * S); x1 = Math.max(x1, (p.x + m.PositionAndShape.Size.width) * S);
      staves.push({ top, bottom: top + 4 * S, spacing: S, ledger: 1 });
      for (const se of m.staffEntries) for (const ve of se.graphicalVoiceEntries) for (const g of ve.notes) {
        const note = g.sourceNote, [vf, i] = g.vfnote || [], head = vf?.note_heads?.[i], at = g.PositionAndShape.AbsolutePosition;
        // Bei Sekunden sitzt ein Kopf auf der anderen Seite des Halses, das weiß nur VexFlow
        const x = head && !note.isRest() ? head.getAbsoluteX() + head.getWidth() / 2 : at.x * S;
        heads.push({ staff, onset: se.relInMeasureTimestamp.RealValue * 4, rest: note.isRest(), grace: !!ve.parentVoiceEntry.IsGrace, midi: note.halfTone + 12, x, y: head && !note.isRest() ? head.y : at.y * S });
      }
    });
    const canvas = host.querySelector('svg'), ink = [...canvas.children].map((n) => n.getBBox()).filter((b) => b.width > 0);
    const top = staves[0].top, bottom = staves.at(-1).bottom;
    const view = {
      x0: x0 - 2 * S, x1: x1 + 2 * S, s: S, top, bottom, box: { x0, x1 },
      y0: Math.min(top - 6 * S, ...ink.map((b) => b.y - S)), y1: Math.max(bottom + 6 * S, ...ink.map((b) => b.y + b.height + S)),
    };
    canvas.setAttribute('viewBox', `${view.x0} ${view.y0} ${view.x1 - view.x0} ${view.y1 - view.y0}`);
    canvas.removeAttribute('width'); canvas.removeAttribute('height'); canvas.removeAttribute('id');
    canvas.remove();
    return { canvas, view, staves, heads };
  };
}
