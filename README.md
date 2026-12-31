# Terrain Factory

A simulator that forms terrain the way geology does. Rock and sediment are laid down, buried and compacted, intruded
by magma, broken by earthquakes, carved and covered by ice, and the landscape is what is left on top. Nothing is
shaped from noise: every process is a physical model with units, checked against an analytic solution or a published law.

The result can be inspected as geology is: in a block diagram, in cross-sections, in borehole logs and on geological maps.
A window of the finished world can be refined to metre detail and exported as ground to drive on in
[Low Range](https://github.com/kKEo/low-range).

## Where it stands

The design is written and the work is split into issues. No part of the simulator runs yet.

- **The design**: [docs/design.md](docs/design.md): the architecture, the world model, the model behind each process and its
  sources, and what the simulator cannot do.
- **The work**: the [milestones](https://github.com/kKEo/terrain-factory/milestones), one for each of twelve phases, and
  the [issues](https://github.com/kKEo/terrain-factory/issues) in them. Each issue is one pull request.

## Tasks

Run `make` to list them. They need Node.js 20 or newer and nothing else installed.

## Licence

MIT, see [LICENSE](LICENSE).
