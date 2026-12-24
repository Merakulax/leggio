"""Leggio - trainiert das kleine Vorzeichen-Netz (src/omr/accnet.js).

    npm run verdacht -- --vorzeichen .leggio/vorzeichen
    npm run verdacht -- --vorzeichen .leggio/vorzeichen --variante original-druck
    python tools/vorzeichen-train.py .leggio/vorzeichen      (braucht numpy und scikit-learn)

Schreibt die Gewichte nach src/omr/accnet.js und gibt die Trefferquote aus, kreuzvalidiert nach Werk.
"""

import base64
import json
import re
import sys
from pathlib import Path

import numpy as np
from sklearn.metrics import confusion_matrix
from sklearn.model_selection import GroupKFold
from sklearn.neural_network import MLPClassifier

HIDDEN = 24
folder = Path(sys.argv[1])
images, labels, works = [], [], []
for meta_file in sorted(folder.glob("*.json")):
    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    w, h = meta["w"], meta["h"]
    images.append(np.fromfile(meta_file.with_suffix(".bin"), np.uint8).reshape(-1, w * h).astype(np.float32) / 255)
    labels += [x[0] for x in meta["labels"]]
    works += [x[1] for x in meta["labels"]]
X, y, group = np.concatenate(images), np.array(labels), np.array(works)


def shifted(X, y):
    """Jedes Bild auch um eine Zelle in alle vier Richtungen verschoben."""
    a = X.reshape(-1, h, w)
    moves = [(0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)]
    return np.concatenate([np.roll(a, m, (1, 2)) for m in moves]).reshape(-1, w * h), np.tile(y, len(moves))


def train(X, y):
    net = MLPClassifier((HIDDEN,), alpha=0.05, learning_rate_init=2e-3, max_iter=6, batch_size=128, random_state=1)
    return net.fit(*shifted(X, y))


def cross_validated(X, y, group):
    p = np.zeros((len(y), 4))
    for a, b in GroupKFold(4).split(X, y, group):
        p[b] = train(X[a], y[a]).predict_proba(X[b])
    return p


# Einige Referenzen verlangen Vorzeichen, die nicht gedruckt sind (fehlender Tonartwechsel): aussortieren
p = cross_validated(X, y, group)
keep = ~((y > 0) & (p[:, 0] > 0.97))
print(f"{(~keep).sum()} von {len(y)} Beispielen ohne gedrucktes Vorzeichen verworfen")
X, y, group = X[keep], y[keep], group[keep]
p = cross_validated(X, y, group)
print("Zeilen: richtig, Spalten: erkannt (keins, Kreuz, Aufloeser, B)")
print(confusion_matrix(y, p.argmax(1)))
print(f"richtig erkannt: {(p.argmax(1) == y).mean():.3f}")

net = train(X, y)
target = Path(__file__).resolve().parent.parent / "src" / "omr" / "accnet.js"
code = target.read_text(encoding="utf-8")
scales = []
for k, c in enumerate(net.coefs_, 1):
    scales.append(np.abs(c).max() / 127)
    data = base64.b64encode(np.round(c / scales[-1]).astype(np.int8).tobytes()).decode()
    code = re.sub(rf"const W{k} = .*;", lambda _: f"const W{k} = '{data}';", code)
    bias = [round(float(b), 4) for b in net.intercepts_[k - 1]]
    code = re.sub(rf"const B{k} = .*;", lambda _: f"const B{k} = {bias};", code)
code = re.sub(r"const S1 = .*;", f"const S1 = {scales[0]:.6g}, S2 = {scales[1]:.6g};", code)
target.write_text(code, encoding="utf-8")
print(f"geschrieben: {target}")
