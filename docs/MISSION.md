<!-- xipzer -->
# Mission

GRIT is a browser survival game on a seeded island chain, with the depth of
Rust, the creature and ecosystem layers of ARK and No Man's Sky, and the world
feel of The Forest, in one server of up to 128 players and no install.

## Where it came from

GRIT began as a small browser survival sandbox: deterministic terrain from a
seed, instanced vegetation, a handful of crafting tiers, survival stats and a
Rust-style HUD. Everything since has grown from that foundation.

The first parity phase added the Rust-style systems one at a time: a
fragment, page and book blueprint tree; base upkeep and decay; a power grid;
crops and livestock; monuments with guaranteed loot and airdrops; biome
creatures with their own AI; and a jungle biome.

The second phase turned the same simulation into a networked game. The world
generation and movement code run unchanged in the browser and in a Node
server, so the server is authoritative and clients predict and reconcile
against it. Interest management keeps 128 players affordable, and PvP,
building, raiding, clans and a wipe cycle run on top.

Alongside those, the survival layer kept growing: bleeding and bandages,
radiation at the space centre, and a naval update with rafts, a steam skiff
and a handcart. Diving a marked salvage site off the coast is the newest
expedition.

## Where it stands

The game is playable solo and on a local dedicated server. The current focus
is visual quality: authored tree meshes, dimensional meadow cover, layered
terrain materials, a real sky, depth-aware water and foam, and a
post-processing stack. Each change is measured against a frame budget on a
real GPU.

## Where it is going

- A landscape that reads as rich and deliberate at every distance, not just
  near the camera.
- Full multiplayer parity for every survival system, still at 128 players.
- The remaining Rust pillars: player economy, raids and shops.
- One signature mechanic of our own. The leading candidate is a
  reputation system, where how you treat other players and the world shapes
  what the world gives back.
