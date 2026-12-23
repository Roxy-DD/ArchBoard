/**
 * Modular edge geometry barrel re-exporting:
 * - `./geometry/types`: Shared routing/export interfaces & port angle constants
 * - `./geometry/primitives`: Curve/orthogonal sampling, intersection math & port projection
 * - `./geometry/routing`: Multi-port slotting, bypass corridors, feedback loops & geometry sampler
 * - `./geometry/clearance`: Bar-side sensing & minimal monotonic export clearance / de-tangling
 * - `./geometry/labels`: Domain header rects & collision-free edge label placement
 */
export * from './geometry/types';
export * from './geometry/primitives';
export * from './geometry/routing';
export * from './geometry/clearance';
export * from './geometry/labels';
