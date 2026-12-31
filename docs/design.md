# Terrain Factory: design

This is the design the issues are cut from. It says what the simulator is made of, which model stands behind each
geological process and where that model comes from, how time is stepped, and what the simulator cannot do.

## Contents

1. [Aims](#aims)
2. [Architecture](#architecture)
3. [World model](#world-model)
4. [Time model](#time-model)
5. [Process models](#process-models)
6. [The order of a step](#the-order-of-a-step)
7. [Viewer and instruments](#viewer-and-instruments)
8. [Nested refinement and export](#nested-refinement-and-export)
9. [Validation](#validation)
10. [Where the work runs](#where-the-work-runs)
11. [Known limits](#known-limits)
12. [References](#references)

## Aims

- **Terrain as a result, not a shape.** The surface is the top of a stack of rock and sediment with a history. Nothing
  is drawn from noise except the first, gentle relief of an initial world and relief below the resolved scale.
- **Physical models with units.** Metres, years, kilograms, pascals. Rates come from the literature and are listed
  with their sources.
- **Testable realism.** Each process is checked against an analytic solution or a published law. Mass is conserved
  and audited at every step.
- **Inspectable like geology.** Block diagram, cross-sections, borehole logs, geological and Quaternary maps.
- **Two scales.** A region of 25 to 100 km over thousands to millions of years, and a window of 1 to 4 km refined to
  metre detail, exported as ground to drive on in Low Range.
- **Live and scripted.** Time can be watched and steered by hand, and a scenario file replays the same history every time.

Not aimed at: predicting a particular real place, plate tectonics at continental scale, or caves and overhangs as true 3-D shapes.

## Architecture

```
scenario JSON / live commands ─┐
                               ▼
 crates/geosim (pure Rust)   World = strata columns + fields + vector objects
   clock → drivers → processes → compaction → isostasy → ledger
        ├─ geosim-server (native, threads)  WebSocket ───────────────┐
        ├─ geosim-wasm   (cdylib)           in a Web Worker ─────────┤ same commands,
        └─ geosim-cli    (native)           headless runs, bench     │ same field frames
                                                                     ▼
 web/  three.js block diagram · cross-section · borehole log · timeline · tools
```

- **`geosim`** is the simulator: a library with no input or output of its own. It is deterministic: a seeded random
  generator, a fixed order of operations, and transcendental functions from `libm`, so that the native and the
  WebAssembly builds give bit-identical worlds for the same seed and commands.
- **`geosim-server`** runs a world natively, on all cores, and speaks to the viewer over a WebSocket. It listens on
  localhost only and is reached through an SSH tunnel when it runs on another machine.
- **`geosim-wasm`** is the same world compiled to WebAssembly, run in a Web Worker. Its interface is plain C-ABI
  exports (`alloc`, `free`, `create`, `command`, `step`, field views, `last_error`), with no generated glue code.
- **`geosim-cli`** runs scenarios without a viewer, writes exports, runs benchmarks and prints state digests.
- **`web/`** is plain JavaScript modules and a vendored three.js: no build step. `sim/client.js` offers one API over
  two transports, so the viewer does not know which backend it talks to.

### Protocol

Both backends take the same **commands** (JSON: load a scenario, add a fault, trigger an earthquake, intrude magma,
set the climate, step, query a section or a borehole, export, snapshot) and send the same **field frames** (binary:
a header, then fields such as surface height, top unit, water depth and ice thickness, quantised, as a difference
from the frame before, deflated). The same commands make up scenario files and the log of a live session, so a
session can be replayed. The exact layout is in `docs/protocol.md`.

### Errors

Every error carries three things: **what** happened, **what to do** about it, and the raw **detail**. The viewer,
the command line and the remote-development commands all show what to do first and the detail last.

## World model

### Grid

A square grid of N×N cells of size `dx`, x to the east, y to the north, z up, heights in metres above present sea
level. Defaults: 512² cells of 100 m (51.2 km); 1024² and larger on the server. Each edge has its own condition:
open (fixed base level or sea), closed, or inflow (a river or an ice lobe entering).

### The column stack

Each cell holds a stack of layers, bottom to top, over a basement of unlimited thickness with its own lithology map.
The stack is stored as a struct of arrays with a fixed number of slots per column (24 at 512², 16 at 1024²).

| Field | Type | Meaning |
| --- | --- | --- |
| `solid` | f32 | Thickness of the grains alone, metres: what is conserved |
| `lith` | u8 | Lithology |
| `grain` | 3 × u8 | Shares of gravel, sand and silt; clay is the rest |
| `burial` | u16 | Greatest effective burial the layer has known: sets its porosity, and does not go back |
| `cement` | u8 | How far loose sediment has turned to rock |
| `flags` | u8 | Metamorphic grade, fault damage, unconformity above |
| `unit` | u16 | The unit the layer belongs to |

About 14 bytes a slot: 88 MB at 512² × 24 and 235 MB at 1024² × 16.

A layer's thickness is derived, `h = solid / (1 − porosity)`, so compaction cannot create or destroy mass. The
surface is the column's base elevation plus the thicknesses. Tectonics and isostasy move the base; deposition and
erosion add and remove layers; intrusions are inserted between layers and lift what is above them.

Operations: **deposit** (merges into the top layer when lithology, grain mix and unit agree), **erode** (takes
"erosive work" and spends it layer by layer, each by its own hardness, so a hard cap rock holds), **insert** at an
interface or an elevation, **split**, and **merge on overflow** (the two most alike neighbours, never across an
unconformity or an intrusion contact unless nothing else is left).

### Units

Each depositional episode, lava flow, ash bed and intrusion is a **unit**: an age span, a facies name and the
process that made it. Units tie the layers of neighbouring columns together. Cross-sections, the legend and the
refinement all work on units.

### Lithologies

About forty, each with density, a porosity curve, erodibility, strength, thermal conductivity and solubility, with
sources in `docs/lithologies.md`:

- loose sediment: gravel, sand, silt, clay, till, loess, peat, volcanic ash, talus, soil;
- sedimentary rock: conglomerate, sandstone, siltstone, shale, limestone, coal, tuff;
- intrusive rock: granite, diorite, gabbro, dolerite; extrusive rock: basalt, andesite, rhyolite;
- metamorphic rock: hornfels, quartzite, marble, slate, schist, gneiss;
- and two that are not rock: **buried ice**, which melts, and **cave void**, which can collapse.

### Fields and vector objects

Fields per cell: base elevation, standing water, ice thickness, debris carried by ice, moving lava, vegetation
cover, temperature and precipitation, horizontal displacement not yet applied, fault damage.

Things thinner than a cell are **vector objects** with their own geometry: faults, dikes, vents and magma sources.
They act on the columns they cross and are drawn as lines and sheets; the refinement turns them into explicit columns.

### Mass ledger

Solid mass in place by class, mass dissolved, magma added, and flux through each edge. The ledger is closed after
every step; a closed world must keep its solid mass to one part in a million.

## Time model

One clock, in years. Instant events (an earthquake, an eruption, a dam burst) wait in a queue and are applied at
their time. A speed dial from 1 year per second to 1 million years per second chooses the regime:

| Regime | Master step | What is resolved |
| --- | --- | --- |
| Human | 0.1 to 10 years | Single earthquakes, eruptions, floods and glacier advances |
| Glacial | 10 to 100 years | Ice dynamics; large earthquakes singly, small ones averaged |
| Geologic | 1 to 10 thousand years | Earthquakes and eruptions as averaged slip and volume; ice sub-stepped |

Averaging is sound for faults because the dislocation model is linear in slip: a thousand small slips deform the
ground as one slip of their sum does. Inside a master step each process sub-steps on its own stability limit.

## Process models

For each process: the model, its main parameters, what it leaves in the strata, and what should emerge without
being drawn. References are listed at the end.

### Drivers

- **Tectonics**: fields of uplift, subsidence and tilt in mm per year, and a regional stress direction that dikes
  and faults obey.
- **Climate**: sea-level temperature from a time series (with glacial cycles of about 100, 41 and 23 thousand
  years), a lapse rate of 6.5 °C per km, and precipitation that rains out as air is lifted along the wind, leaving a rain shadow.
- **Sea level**: a eustatic curve; relative sea level is that minus the isostatic movement of the ground.
- **Vegetation**: a cover between 0 and 1 from temperature, precipitation and time since disturbance. It lowers
  erodibility, raises the stable slope and stops deflation by wind.

### Weathering and hillslopes

- **Soil production** falls off under its own cover: `P = P0 · e^(−h/h*)`, with `P0` of 50 to 300 m per million
  years and `h*` near 0.5 m (Heimsath et al. 1997). Frost cracking adds to it where the ground spends time between
  −3 and −8 °C (Hales & Roering 2007). The grain mix of the regolith follows the parent rock.
- **Creep** is non-linear: `q = −D·∇z / (1 − (|∇z|/Sc)²)`, with `D` of 0.003 to 0.03 m² per year and a critical
  slope `Sc` near 1 (Roering et al. 1999).
- **Landslides** start where the infinite-slope factor of safety falls below 1 (cohesion, friction angle, soil depth,
  wetness), and run out by a reach angle that falls with volume. Rock faces shed rockfall into talus at repose.

Emerges: a soil mantle, convex hilltops, threshold slopes, scars and deposits, talus aprons.

### Rivers

- **Routing**: depressions are filled to their spill level by priority-flood (Barnes et al. 2014); each cell drains
  to its steepest neighbour; discharge is summed down the tree in topological order.
- **Incision and transport**: stream power with deposition, `∂z/∂t = U − K·Q^m·S^n + G·Qs/Q`, with `m ≈ 0.5`,
  `n ≈ 1`, solved implicitly in one pass up the tree (Braun & Willett 2013; Davy & Lague 2009; Yuan et al. 2019),
  with alluvium and bedrock kept apart (Shobe et al. 2017). `K` comes from the layer being cut, from about 10⁻⁷ for
  granite to 10⁻⁴ for loose sediment (Stock & Montgomery 1999), so layers of different hardness make knickpoints.
- **Grain sizes**: four classes. A class is entrained when the bed shear stress exceeds its Shields threshold and
  settles at its own velocity, so gravel drops first and clay last.
- **Overbank and fans**: flow above bankfull spreads fines beside the channel; where a valley opens, flow spreads
  and builds a fan.

Emerges: valley networks, knickpoints, alluvial fans, floodplains, downstream fining.

### Sedimentation in standing water

- **Deltas**: bedload entering a lake or the sea fills the space from the inlet outward: topset at water level,
  foreset at repose, bottomset beyond.
- **Suspended load** spreads as a plume and settles by class: silt near the mouth, clay across the basin.
- **Shelf**: diffusion that weakens with depth below wave base.
- **Carbonate**: production falls with depth as light does, `G = Gm · tanh(I0·e^(−kz) / Ik)`, and with muddy water
  (Bosscher & Schlager 1992). It makes limestone.
- **Coast**: waves cut cliffs and platforms at sea level and move sand along the shore.
- **Recording**: each deposit is a layer with a facies; a gap in age at a boundary is flagged as an unconformity.

Emerges: deltas with clinoforms, lake clays, marine sequences that follow sea level, limestone banks, angular unconformities.

### Compaction and diagenesis

- **Mechanical compaction** follows Athy's law, `φ = φ0 · e^(−c·z)`, with `z` the depth that would give the layer's
  effective stress under hydrostatic pressure. Coefficients per lithology are those of Sclater & Christie (1980):
  sand `φ0` 0.49 and `c` 0.27 per km, shale 0.63 and 0.51, chalk 0.70 and 0.71. It is irreversible: a layer keeps the
  porosity of its greatest burial.
- **Consolidation takes time** in fine sediment. Porosity moves toward its equilibrium with a lag `τ = H²/c_v`
  (Terzaghi 1943), so mud buried quickly stays under-compacted and over-pressured.
- **Other loads count**: ice, lava and water. Sediment that has lain under an ice sheet stays over-consolidated.
  Shaking compacts loose saturated sand (see earthquakes).
- **Lithification**: a cement index grows with time and temperature (the geothermal gradient, plus heat from
  intrusions). Strength and erodibility change with it continuously; at thresholds sand is named sandstone, mud
  shale, peat lignite and then coal.

Emerges: basins that sink under their own fill, drape over buried hills and intrusions, sand bodies that end up
standing above compacted mud, hard rock where there was loose sediment.

### Isostasy

The lithosphere is a thin elastic plate over a fluid mantle: `D·∇⁴w + Δρ·g·w = q`, with `D = E·Te³ / (12(1 − ν²))`
and an elastic thickness `Te` of 10 to 40 km. It is solved by Fourier transform on a padded domain. Loads are
sediment, water, ice, lava and the density contrast of intrusions; erosion unloads. Fast loads are followed with a
viscous lag of a few thousand years.

Emerges: flexural basins beside loads, rebound of eroded ranges, depression and rebound under ice with a forebulge.

### Faults and earthquakes

- **Faults** are vector objects: a trace, dip, rake (normal, reverse, strike-slip or oblique), down-dip width and a
  long-term slip rate.
- **The cycle**: slip deficit builds at the slip rate and is released in earthquakes. Recurrence follows a Brownian
  passage time (Matthews et al. 2002), small events the Gutenberg–Richter law. Rupture length, area and slip scale
  with magnitude as in Wells & Coppersmith (1994), `log L = −3.22 + 0.69·M` and `log D = −4.80 + 0.69·M`; slip on
  the plane tapers to the tips with a k⁻² roughness (Mai & Beroza 2002).
- **Deformation**: the surface displacement of each rectangular patch is Okada's (1985) closed-form solution for a
  dislocation in an elastic half-space. The vertical part moves the column bases. The horizontal part gathers in
  accumulators and moves whole columns once it exceeds half a cell; where the fault plane crosses a column, the part
  above the plane moves with the hanging wall and the part below stays, so a thrust repeats strata and a normal fault omits them.
- **Geological structure** is the sum of such earthquakes, the flexural answer to the loads they make, and the
  erosion and deposition that follow (King, Stein & Rundle 1988).
- **Shaking**: peak ground acceleration from a ground-motion equation of the Boore & Atkinson (2008) form, amplified on soft sediment.
- **Landslides**: a slope fails when shaking exceeds its critical acceleration `a_c = (FS − 1)·g·sin α`; displacement
  follows Jibson's (2007) regression of the Newmark (1965) model. Deposits can dam valleys.
- **Liquefaction**: loose saturated sand and silt settle by a few percent of their thickness and spread toward free faces.
- **Damage**: rock beside a fault is weakened, which rivers find.

Emerges: scarps that soften with age, horsts, grabens and tilted blocks with wedge-shaped fill, offset streams,
repeated strata under thrusts, landslide-dammed lakes, valleys along faults.

### Magma intrusion

- **Source**: a reservoir at depth with a supply rate and a composition (mafic, intermediate or felsic), which sets
  the density, viscosity and temperature of the magma. Overpressure builds with supply until the roof breaks.
- **Dikes** open across the least compressive stress and rise while the magma is lighter than its host. The host
  density comes from the compaction model, so the **level of neutral buoyancy** (Lister & Kerr 1991) is found, not
  given. A dike that reaches it, or a stiff layer over a weak one (Kavanagh et al. 2006), turns into a sill; one that
  keeps its overpressure to the surface erupts; one that loses it stalls.
- **Sills** spread along the interface and lift what is above them by their own thickness. When a sill is wide
  against its depth the roof bends and it swells into a **laccolith**: for a clamped plate
  `w(r) = ΔP·(a² − r²)² / (64·D)` (Pollard & Johnson 1973), flattened on top by the weight of the magma (Bunger &
  Cruden 2011). Thickness against width follows the scaling of tabular intrusions (McCaffrey & Petford 1997).
- **Plutons** are large tabular bodies low in the stack that make room by lifting their roof and sinking their floor.
- **Ground deformation**: a pressurised chamber as a Mogi (1958) source, `u_z = (1 − ν)·ΔV·d / (π·(r² + d²)^1.5)`;
  opening dikes and sills as Okada's tensile dislocations.
- **Cooling**: a sheet of half-width `a` cools as `T = T0 + ½(Tm − T0)·[erf((a − x)/2√κt) + erf((a + x)/2√κt)]`
  (Jaeger 1964). The peak temperature each host layer reaches sets its contact metamorphism: shale to hornfels,
  limestone to marble, sandstone to quartzite, coal to anthracite.
- **Rock type** follows composition and cooling rate: basalt, dolerite or gabbro; rhyolite, porphyry or granite.

Emerges: domes with upturned strata, sill-capped mesas, dikes that stand as walls after erosion, hard metamorphic
rims, granite unroofed into domes.

### Volcanism

- **Eruption** happens where a dike reaches the surface. Style follows composition: effusive for mafic magma, explosive for felsic.
- **Lava** flows as a Bingham fluid from cell to cell, with a critical thickness set by its yield strength and the
  slope, and stops as it cools. Each flow is a unit.
- **Cones** build at the angle of repose around a vent. **Ash** falls from a plume carried by the wind and thins
  exponentially with the square root of the area covered (Pyle 1989): a marker bed of one age across the whole map.
- **Calderas** collapse by the volume that left the chamber.

Emerges: lava plateaus and shields, cones, stratovolcanoes of lava and ash, calderas with lakes, valleys dammed by lava.

### Ice

- **Mass balance** by positive degree days over a seasonal temperature cycle (Reeh 1991): snow where it is cold, melt
  in proportion to the warmth above freezing.
- **Flow** by the shallow-ice approximation with Glen's law (`n = 3`), flux `q = −D·∇s` with
  `D = 2A·(ρg)ⁿ·Hⁿ⁺²·|∇s|ⁿ⁻¹ / (n + 2)`, plus basal sliding (Weertman 1957). The thickness equation is stepped
  semi-implicitly. An ice sheet beyond the map enters as an inflow along an edge.
- **Erosion**: abrasion in proportion to the square of the sliding speed (Hallet 1979), and quarrying. What is
  eroded is carried as debris at the base and on the surface.

Emerges: U-shaped valleys, cirques, overdeepened basins, fjords, hanging valleys.

### Glacial and postglacial deposits

- **Till** is laid down under sliding ice (lodgement) and where debris-rich ice melts (melt-out). At a margin that
  stands still the debris piles into an **end moraine**; an advancing margin pushes loose sediment into ridges.
- **Water under the ice** follows Shreve's (1972) potential, `φ = ρw·g·zb + ρi·g·H`, which obeys the ice surface far
  more than the bed. Where it gathers it cuts **tunnel valleys** and, near the margin, leaves sand and gravel as **eskers**.
- **Meltwater** leaves the margin as rivers with a heavy load and builds an **outwash plain** through the river
  model, gravel near the ice and sand beyond. Ice counts as ground for routing, so water runs along the margin in
  **spillways** and ponds against it in **ice-dammed lakes** with varved clay, which can burst.
- **Dead ice** buried under outwash is a layer in the stack. It melts slowly under its cover (Østrem 1959) and the
  ground above it sinks into **kettles**, between **kames** left by sediment that lay on or against the ice.
- **Rebound**: the ground rises as the ice goes; with the sea-level curve this gives shorelines that end up raised and tilted.
- **After the ice**: frost weathering and solifluction beyond the margin; fast reworking of fresh loose slopes
  (Church & Ryder 1972); lakes that fill with organic mud and marl; peat where the water table stays at the surface.

Emerges: till plains, moraine arcs, drumlin fields, ribbon lakes in tunnel valleys, eskers, sandurs, kettle lakes
and bogs, ice-marginal valleys, raised shorelines.

### Wind

- **Deflation** from ground that is dry, bare and loose: outwash plains, lake beds, beaches.
- **Loess**: silt carried in suspension and settled downwind, thinning with distance from its source.
- **Dunes**: sand moved as slabs that hop downwind, settle more readily on sand than on bare ground, are sheltered
  in the lee and slide at the angle of repose (Werner 1995). Resolved dunes need cells of a few metres, so at the
  regional scale sand is kept as a sheet with a thickness.

Emerges: loess blankets, dune fields; barchans, ridges and parabolic dunes at the fine scale.

### Karst

- **Dissolution** of carbonate at the equilibrium rate for the runoff, temperature and soil carbon dioxide (White
  1984), usually 20 to 100 mm per thousand years. The mass leaves as dissolved load and is counted in the ledger.
- **Underground drainage**: on carbonate part of the runoff sinks; closed depressions drain downward and are not
  filled as lakes; the water returns at springs along the contact below.
- **Dolines** grow where sinking water gathers, since more water dissolves more. **Voids** form at the water table
  as layers of their own and collapse when the roof is too thin for its span.

Emerges: dolines, dry valleys, poljes, collapse sinkholes, springs at the foot of limestone.

## The order of a step

1. Climate, sea level and vegetation for the new time.
2. Tectonics: uplift fields; slip deficit; earthquakes that fall due (deformation, shaking, landslides, liquefaction).
3. Magma: supply; intrusions and eruptions that fall due; cooling and metamorphism.
4. Ice, where there is any: flow, erosion, debris, deposits, meltwater.
5. Surface: weathering, creep, landslides, routing, rivers, standing water, coast, wind, karst.
6. Compaction and lithification, column by column.
7. Isostasy.
8. Bookkeeping: merging of layers, the ledger, diagnostics, a snapshot when one is due.

## Viewer and instruments

- **Block diagram**: the surface, with the strata on the four side walls and on a cutting plane that can be dragged
  through the block, at a chosen vertical exaggeration. Slopes are coloured by the layer that crops out at each height.
- **Map modes**: bedrock geology, surficial (Quaternary) deposits, elevation, slope, discharge, erosion and
  deposition rate, sediment thickness, porosity, age, ice thickness and velocity, shaking, temperature.
- **Cross-section**: along any line, with standard lithology patterns, faults, dikes, water and ice.
- **Borehole log**: the column at a point, with depth, unit, age, porosity, density and pressure.
- **Timeline**: play, pause, the speed dial, the curves of temperature and sea level, and the events.
- **Tools**: draw a fault, trigger an earthquake, place a magma source, intrude now, start an ice age, set sea level,
  raise or lower ground, set the wind.

## Nested refinement and export

1. Pick a window of 1 to 4 km on the regional map.
2. Build a fine grid of 1 to 4 m. Layer interfaces are interpolated unit by unit, not blended column by column.
   Faults and dikes are rasterised exactly. Channels get the width and depth their discharge calls for, and a
   meandering or a braided course by the slope–discharge threshold of Leopold & Wolman (1957).
3. Run 500 to 10,000 years of the fine-scale processes with the regional world as boundary: cliffs and benches where
   hard layers crop out, talus, gullies, bars, landslide shapes, dunes, dolines, the hummocks of dead-ice ground.
4. Add relief below the resolved scale. It is stochastic, but conditioned on material, process and flow direction,
   with the roughness each kind of ground has.
5. Classify the surface and export: a 16-bit height map with a material map, or a Low Range lab track: 512 m on a
   0.5 m grid or 1024 m on a 1 m grid, with lakes as pools and water at 0 m.

## Validation

| Process | Checked against |
| --- | --- |
| Compaction | Athy's porosity profile; decompaction returns the first thickness |
| Consolidation | Terzaghi's solution |
| Isostasy | Deflection under a line load, `w = w0·e^(−x/α)·(cos x/α + sin x/α)` |
| Faults | Okada's published reference values; scarp decay by diffusion (error function) |
| Earthquake catalogue | b-value, recurrence, moment balance against slip rate |
| Rivers | Steady slope–area relation `S = (U/K)^(1/n)·A^(−m/n)`; knickpoint speed `K·A^m` |
| Hillslopes | Hilltop curvature `−U/D` |
| Ice | Halfar's (1983) spreading dome; steady profiles of Bueler et al. (2005) |
| Intrusions | Jaeger's cooling curve; Mogi uplift; the clamped-plate profile |
| Wind | Exponential thinning of loess; dune repose |
| Everything | Mass conserved to 10⁻⁶; same digest natively and in WebAssembly |

Emergent measures are compared with nature: Hack's law, drainage density, the cross-profile of glaciated valleys,
the sizes of moraines, kettles, sills and laccoliths.

## Where the work runs

Building, testing, benchmarking and long simulations run on a Linode that is made on demand with Terraform and
deleted afterwards; a time limit deletes one that is forgotten. The developer's own computer edits files and draws
the viewer. See [infra/dev/README.md](../infra/dev/README.md).

## Known limits

- **Columns, not volumes.** No overhangs, no recumbent folds. Caves exist only as void layers. Dipping faults are
  handled by splitting columns at the fault plane, which is exact for rigid blocks and approximate otherwise.
- **Unsettled science.** Drumlins and patterned ground have no agreed first-principles model. They are parametrised,
  aligned with the fields that shape them, and named as such here.
- **Below the cell size.** Relief finer than the grid is stochastic and conditioned on physical fields. It has the
  right statistics, not a history.
- **Not a forecast.** The simulator makes worlds that obey the same laws as real ones. It does not reproduce a given place.
- **One thread in the browser.** The WebAssembly backend runs on one core; large worlds belong on the server.

## References

- Athy, L. F. (1930). Density, porosity, and compaction of sedimentary rocks. *AAPG Bulletin* 14.
- Barnes, R., Lehman, C. & Mulla, D. (2014). Priority-flood: an optimal depression-filling and watershed-labeling algorithm for digital elevation models. *Computers & Geosciences* 62.
- Boore, D. M. & Atkinson, G. M. (2008). Ground-motion prediction equations for the average horizontal component of PGA, PGV, and 5%-damped PSA. *Earthquake Spectra* 24.
- Bosscher, H. & Schlager, W. (1992). Computer simulation of reef growth. *Sedimentology* 39.
- Braun, J. & Willett, S. D. (2013). A very efficient O(n), implicit and parallel method to solve the stream power equation governing fluvial incision and landscape evolution. *Geomorphology* 180–181.
- Bueler, E. et al. (2005). Exact solutions and verification of numerical models for isothermal ice sheets. *Journal of Glaciology* 51.
- Bunger, A. P. & Cruden, A. R. (2011). Modeling the growth of laccoliths and large mafic sills: role of magma body forces. *Journal of Geophysical Research* 116.
- Church, M. & Ryder, J. M. (1972). Paraglacial sedimentation: a consideration of fluvial processes conditioned by glaciation. *GSA Bulletin* 83.
- Davy, P. & Lague, D. (2009). Fluvial erosion/transport equation of landscape evolution models revisited. *Journal of Geophysical Research* 114.
- Hales, T. C. & Roering, J. J. (2007). Climatic controls on frost cracking and implications for the evolution of bedrock landscapes. *Journal of Geophysical Research* 112.
- Halfar, P. (1983). On the dynamics of the ice sheets 2. *Journal of Geophysical Research* 88.
- Hallet, B. (1979). A theoretical model of glacial abrasion. *Journal of Glaciology* 23.
- Heimsath, A. M., Dietrich, W. E., Nishiizumi, K. & Finkel, R. C. (1997). The soil production function and landscape equilibrium. *Nature* 388.
- Jaeger, J. C. (1964). Thermal effects of intrusions. *Reviews of Geophysics* 2.
- Jibson, R. W. (2007). Regression models for estimating coseismic landslide displacement. *Engineering Geology* 91.
- Kavanagh, J. L., Menand, T. & Sparks, R. S. J. (2006). An experimental investigation of sill formation and propagation in layered elastic media. *Earth and Planetary Science Letters* 245.
- King, G. C. P., Stein, R. S. & Rundle, J. B. (1988). The growth of geological structures by repeated earthquakes 1. Conceptual framework. *Journal of Geophysical Research* 93.
- Leopold, L. B. & Wolman, M. G. (1957). River channel patterns: braided, meandering, and straight. *USGS Professional Paper* 282-B.
- Lister, J. R. & Kerr, R. C. (1991). Fluid-mechanical models of crack propagation and their application to magma transport in dykes. *Journal of Geophysical Research* 96.
- Mai, P. M. & Beroza, G. C. (2002). A spatial random field model to characterize complexity in earthquake slip. *Journal of Geophysical Research* 107.
- Matthews, M. V., Ellsworth, W. L. & Reasenberg, P. A. (2002). A Brownian model for recurrent earthquakes. *Bulletin of the Seismological Society of America* 92.
- McCaffrey, K. J. W. & Petford, N. (1997). Are granitic intrusions scale invariant? *Journal of the Geological Society* 154.
- Mogi, K. (1958). Relations between the eruptions of various volcanoes and the deformations of the ground surfaces around them. *Bulletin of the Earthquake Research Institute* 36.
- Newmark, N. M. (1965). Effects of earthquakes on dams and embankments. *Géotechnique* 15.
- Okada, Y. (1985). Surface deformation due to shear and tensile faults in a half-space. *Bulletin of the Seismological Society of America* 75.
- Østrem, G. (1959). Ice melting under a thin layer of moraine, and the existence of ice cores in moraine ridges. *Geografiska Annaler* 41.
- Pollard, D. D. & Johnson, A. M. (1973). Mechanics of growth of some laccolithic intrusions in the Henry Mountains, Utah, II. *Tectonophysics* 18.
- Pyle, D. M. (1989). The thickness, volume and grainsize of tephra fall deposits. *Bulletin of Volcanology* 51.
- Reeh, N. (1991). Parameterization of melt rate and surface temperature on the Greenland ice sheet. *Polarforschung* 59.
- Roering, J. J., Kirchner, J. W. & Dietrich, W. E. (1999). Evidence for nonlinear, diffusive sediment transport on hillslopes and implications for landscape morphology. *Water Resources Research* 35.
- Sclater, J. G. & Christie, P. A. F. (1980). Continental stretching: an explanation of the post-mid-Cretaceous subsidence of the central North Sea basin. *Journal of Geophysical Research* 85.
- Shobe, C. M., Tucker, G. E. & Barnhart, K. R. (2017). The SPACE 1.0 model: a Landlab component for 2-D calculation of sediment transport, bedrock erosion, and landscape evolution. *Geoscientific Model Development* 10.
- Shreve, R. L. (1972). Movement of water in glaciers. *Journal of Glaciology* 11.
- Stock, J. D. & Montgomery, D. R. (1999). Geologic constraints on bedrock river incision using the stream power law. *Journal of Geophysical Research* 104.
- Terzaghi, K. (1943). *Theoretical Soil Mechanics*. Wiley.
- Weertman, J. (1957). On the sliding of glaciers. *Journal of Glaciology* 3.
- Wells, D. L. & Coppersmith, K. J. (1994). New empirical relationships among magnitude, rupture length, rupture width, rupture area, and surface displacement. *Bulletin of the Seismological Society of America* 84.
- Werner, B. T. (1995). Eolian dunes: computer simulations and attractor interpretation. *Geology* 23.
- White, W. B. (1984). Rate processes: chemical kinetics and karst landform development. In *Groundwater as a Geomorphic Agent*, ed. R. G. LaFleur. Allen & Unwin.
- Yuan, X. P., Braun, J., Guerit, L., Rouby, D. & Cordonnier, G. (2019). A new efficient method to solve the stream power law model taking into account sediment deposition. *Journal of Geophysical Research: Earth Surface* 124.
