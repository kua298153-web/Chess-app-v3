import type { EvaluatedEngineEntry } from '../types/chess.ts';

/**
 * Audited engine catalog for Ashlok Chess.
 * Stockfish 19.0.2 WASM is the sole analysis engine and default opponent.
 * External engines are only marked `availableInPlay: true` if verified
 * end-to-end via UCI handshake + legal move tests in our target runtime.
 */
export const EVALUATED_ENGINES: EvaluatedEngineEntry[] = [
  {
    id: 'stockfish-19',
    name: 'Stockfish 19.0.2',
    version: '19.0.2 WASM',
    repository: 'https://github.com/official-stockfish/Stockfish',
    language: 'C++ -> WebAssembly (single-thread)',
    license: 'GPL-3.0-or-later',
    architecture: 'Universal WASM (ARM64 / ARMv7 / x86_64)',
    networkRequired: 'Embedded NNUE inside stockfish-19-single.wasm (99.1 MB)',
    estimatedMemoryMb: 145,
    status: 'available',
    availableInPlay: true,
    analysisAllowed: true,
    estimatedElo: 3600,
    compatibilityNotes:
      'Bundled offline in APK assets/www/engine/. Sole analysis engine and default Play opponent.',
  },
  {
    id: 'ashlok-tactician',
    name: 'Ashlok Tactician (UCI)',
    version: '1.0 TS-Worker',
    repository: 'local://web/src/engine/ashlokBotEngine.ts',
    language: 'TypeScript + chessops (Web Worker UCI)',
    license: 'GPL-3.0-or-later',
    architecture: 'Universal JS Worker (ARM64 / x86_64)',
    networkRequired: 'None (classical PST + tactical mobility evaluation)',
    estimatedMemoryMb: 8,
    status: 'available',
    availableInPlay: true,
    analysisAllowed: false,
    estimatedElo: 1550,
    compatibilityNotes:
      'Verified offline UCI Web Worker alternative built for Ashlok Chess Play mode. Emphasizes captures, checks, and king-side initiative.',
  },
  {
    id: 'ashlok-positional',
    name: 'Ashlok Club Positional (UCI)',
    version: '1.0 TS-Worker',
    repository: 'local://web/src/engine/ashlokBotEngine.ts',
    language: 'TypeScript + chessops (Web Worker UCI)',
    license: 'GPL-3.0-or-later',
    architecture: 'Universal JS Worker (ARM64 / x86_64)',
    networkRequired: 'None (classical structure + bishop pair evaluation)',
    estimatedMemoryMb: 8,
    status: 'available',
    availableInPlay: true,
    analysisAllowed: false,
    estimatedElo: 1450,
    compatibilityNotes:
      'Verified offline UCI Web Worker alternative built for Ashlok Chess Play mode. Favors solid structure, bishop pair, and center control.',
  },
  {
    id: 'patricia',
    name: 'Patricia',
    version: '5.1',
    repository: 'https://github.com/Adam-Kulju/Patricia',
    language: 'C++',
    license: 'MIT',
    architecture: 'x86_64 Linux/Windows releases only (no WASM / Android ARM64 release)',
    networkRequired: 'Embedded NNUE (~40 MB)',
    estimatedMemoryMb: 128,
    status: 'incompatible',
    availableInPlay: false,
    analysisAllowed: false,
    compatibilityNotes:
      'Incompatible in current build: upstream ships x86_64 binaries only and no Emscripten/NDK toolchain is bundled to cross-compile WASM or Android ARM64.',
  },
  {
    id: 'ethereal',
    name: 'Ethereal',
    version: '14.00',
    repository: 'https://github.com/AndyGrant/Ethereal',
    language: 'C',
    license: 'GPL-3.0',
    architecture: 'x86_64 AVX2/PEXT/SSSE3 Windows releases only',
    networkRequired: 'NNUE weights (optional/embedded in later builds)',
    estimatedMemoryMb: 96,
    status: 'incompatible',
    availableInPlay: false,
    analysisAllowed: false,
    compatibilityNotes:
      'Incompatible in current build: requires x86_64 SIMD or custom Emscripten/NDK compilation; no WASM or Android ARM64 artifact.',
  },
  {
    id: 'plentychess',
    name: 'PlentyChess',
    version: '8.0.0',
    repository: 'https://github.com/Yoshie2000/PlentyChess',
    language: 'C++',
    license: 'GPL-3.0',
    architecture: 'Native android-neon ARM64 binary exists in GitHub releases',
    networkRequired: 'Embedded NNUE',
    estimatedMemoryMb: 140,
    status: 'unverified',
    availableInPlay: false,
    analysisAllowed: false,
    compatibilityNotes:
      'Disabled until device-verified: upstream provides PlentyChess-8.0.0-android-neon, but ARM64 ELF binaries cannot be verified in x86_64 CI/Robolectric and W^X targetSdk 36 requires JNI packaging + real ARM64 device tests.',
  },
  {
    id: 'luckychess',
    name: 'LuckyChess',
    version: '2.0',
    repository: 'https://github.com/razvanfilea/LuckyChess',
    language: 'Rust',
    license: 'GPL-3.0',
    architecture: 'Linux/macOS/Windows native binaries in v2.0 release',
    networkRequired: 'None / lightweight NN',
    estimatedMemoryMb: 48,
    status: 'incompatible',
    availableInPlay: false,
    analysisAllowed: false,
    compatibilityNotes:
      'Incompatible in current build: v2.0 release has no prebuilt WASM or Android ARM64 artifact and Rust/wasm-pack is not installed in the build container.',
  },
  {
    id: 'maia-2',
    name: 'Maia-2',
    version: 'maia2-uci 1.0.3',
    repository: 'https://github.com/ChessWaveIO/maia2-uci',
    language: 'Rust + ONNX Runtime',
    license: 'MIT',
    architecture: 'x86_64 Linux/Windows CPU/GPU releases only',
    networkRequired: 'maia2.onnx (~90 MB) + ONNX Runtime shared library',
    estimatedMemoryMb: 350,
    status: 'incompatible',
    availableInPlay: false,
    analysisAllowed: false,
    compatibilityNotes:
      'Incompatible in WebView/current container: depends on native ONNX Runtime + 90 MB model file; no WASM or Android ARM64 release.',
  },
  {
    id: 'lc0',
    name: 'Leela Chess Zero (Lc0)',
    version: '0.33.0-rc0',
    repository: 'https://github.com/LeelaChessZero/lc0',
    language: 'C++',
    license: 'GPL-3.0',
    architecture: 'Standalone Android OEX APK (lc0-v0.33.0-rc0-android.apk)',
    networkRequired: 'External PB/ONNX weights (25–120 MB)',
    estimatedMemoryMb: 420,
    status: 'incompatible',
    availableInPlay: false,
    analysisAllowed: false,
    compatibilityNotes:
      'Incompatible as embedded opponent: requires external neural weights and native OpenCL/BLAS runtime (distributed as separate OEX app, not WebView WASM).',
  },
];

export function getAvailablePlayableEngines(): EvaluatedEngineEntry[] {
  return EVALUATED_ENGINES.filter((e) => e.availableInPlay && e.status === 'available');
}
