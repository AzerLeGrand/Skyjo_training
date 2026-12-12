"""The network in PyTorch, identical to src/ai/neural/net.js.

Inputs (src/ai/neural/encode.js): categorical features (each one-hot over `size` values; the
features of a "shared" group use the same inputs, so they add up) and dense values. The first layer is linear on the full input vector; it is written as an embedding
(one row per one-hot input, summed over the features) plus a linear layer on the dense values,
which is the same computation without building the mostly-zero vector.
ReLU between layers, none on the outputs: [win logit, round points / roundDiffScale].
"""
import math

import torch
from torch import nn


def one_hot_offsets(spec):
    """First one-hot input of each categorical feature (same as encode.js inputOffsets: the
    features of a shared group use the same inputs, which then add up)."""
    offsets, at = [], 0
    for g in spec["groups"]:
        for _ in range(g["count"]):
            offsets.append(at)
            if not g["shared"]:
                at += g["size"]
        if g["shared"]:
            at += g["size"]
    return offsets, at


class SkyjoNet(nn.Module):
    def __init__(self, spec, hidden):
        super().__init__()
        offsets, n_one_hot = one_hot_offsets(spec)
        n_dense = len(spec["dense"])
        if n_one_hot + n_dense != spec["inputSize"]:
            raise ValueError("encoder spec: inconsistent input size")
        self.spec = spec
        self.hidden = list(hidden)
        self.register_buffer("offsets", torch.tensor(offsets, dtype=torch.long))
        self.one_hot = nn.Embedding(n_one_hot, hidden[0])
        self.dense = nn.Linear(n_dense, hidden[0])
        sizes = list(hidden) + [2]
        self.layers = nn.ModuleList(nn.Linear(sizes[i], sizes[i + 1]) for i in range(len(sizes) - 1))
        # The one-hot rows start at zero: a column type never seen in the data then adds nothing,
        # instead of a random value that the move search would exploit. Dense inputs: He init.
        nn.init.zeros_(self.one_hot.weight)
        nn.init.normal_(self.dense.weight, 0.0, math.sqrt(2.0 / n_dense))
        nn.init.zeros_(self.dense.bias)

    def forward(self, cats, dense):
        """cats: (B, features) integer tensor, dense: (B, D) float tensor -> (B, 2)."""
        h = self.one_hot(cats.long() + self.offsets).sum(dim=1) + self.dense(dense)
        for layer in self.layers:
            h = layer(torch.relu(h))
        return h

    def export_weights(self):
        """Weights in the order and layout of net.js: for each layer, W (in x out) then b."""
        w1 = torch.cat([self.one_hot.weight, self.dense.weight.t()], dim=0)
        out = [(w1, self.dense.bias)]
        for layer in self.layers:
            out.append((layer.weight.t(), layer.bias))
        return [(w.detach().cpu().contiguous(), b.detach().cpu().contiguous()) for w, b in out]
