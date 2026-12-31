# Terrain Factory

A simulator that forms terrain the way geology does. Rock and sediment are laid down, buried and compacted, intruded
by magma, broken by earthquakes, carved and covered by ice, and the landscape is what is left on top. Nothing is
shaped from noise: every process is a physical model with units, checked against an analytic solution or a published law.

The result can be inspected as geology is: in a block diagram, in cross-sections, in borehole logs and on geological maps.
A window of the finished world can be refined to metre detail and exported as ground to drive on in
[Low Range](https://github.com/kKEo/low-range).

## Where it stands

The design is written, the work is split into issues, and the machine that builds and tests it can be made on
demand. No part of the simulator runs yet.

- **The design**: [docs/design.md](docs/design.md): the architecture, the world model, the model behind each process and its
  sources, and what the simulator cannot do.
- **The work**: the [milestones](https://github.com/kKEo/terrain-factory/milestones), one for each of twelve phases, and
  the [issues](https://github.com/kKEo/terrain-factory/issues) in them. Each issue is one pull request. The list is
  kept as data in [tools/issues](tools/issues) and put on GitHub by `make issues`.
- **The dev machine**: [infra/dev/README.md](infra/dev/README.md): building, testing and simulating run on a strong
  Linode that is made when work starts and destroyed when it ends, with a time limit that deletes a forgotten one.

## Tasks

Run `make` to list them. `make test` needs Node.js 20 or newer and nothing else. The tasks that begin with `remote-`
work with the dev machine; `make remote-check` says what they need.

## Licence

MIT, see [LICENSE](LICENSE).
