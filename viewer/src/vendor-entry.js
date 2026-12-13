// Everything the viewer needs from npm, bundled once into viewer/vendor.js (window.HV) so the map works offline.
import ForceGraph3D from "3d-force-graph";
import * as THREE from "three";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import SpriteText from "three-spritetext";
window.HV = { ForceGraph3D, THREE, UnrealBloomPass, SpriteText };
