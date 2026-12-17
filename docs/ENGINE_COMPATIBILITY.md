# Ashlok Chess — Playable Engine Compatibility Audit

All playable opponents use our modular `UciEngineSession` adapter (`web/src/engine/EngineAdapter.ts`) and are strictly quarantined from Analysis (`analysisAllowed: false` for all non-Stockfish engines). Engines are only exposed in **Play** (`availableInPlay: true`) after passing UCI handshake, option configuration, and legal-move verification inside `web/tests/platform.test.ts`.

| Engine | Version | License | Architecture / Packaging | Network / Assets | Est. RAM | Analysis Allowed | Play Status | Notes |
|---|---|---|---|---|---|---|---|---|
| **Stockfish** | 19.0.2 | GPL-3.0-or-later | Single-thread WASM (`stockfish-19-single.wasm`) | Embedded NNUE inside 99.1 MB WASM | ~145 MB | **Yes (Sole Engine)** | **Available (Default)** | Verified offline in APK & Node tests (`UCI_ShowWDL`, Skill 0–20). |
| **Ashlok Tactician** | 1.0 | GPL-3.0-or-later | TypeScript + `chessops` UCI Web Worker | None (classical PST + tactical mobility) | ~8 MB | No | **Available** | Verified UCI handshake, legal move generation, ~1550 Elo tactical bias. |
| **Ashlok Club Positional** | 1.0 | GPL-3.0-or-later | TypeScript + `chessops` UCI Web Worker | None (classical structure + bishop pair) | ~8 MB | No | **Available** | Verified UCI handshake, legal move generation, ~1450 Elo positional bias. |
| **Patricia** | 5.1 | MIT | Upstream provides x86_64 Linux/Windows only | Embedded NNUE (~40 MB) | ~128 MB | No | Incompatible | No upstream WASM or Android ARM64 binary; no Emscripten/NDK toolchain in build container. |
| **Ethereal** | 14.00 | GPL-3.0 | Upstream requires x86_64 SIMD (`AVX2`/`SSSE3`) | Optional NNUE | ~96 MB | No | Incompatible | No upstream WASM or Android ARM64 build. |
| **PlentyChess** | 8.0.0 | GPL-3.0 | Upstream offers `PlentyChess-8.0.0-android-neon` (ARM64) | Embedded NNUE | ~140 MB | No | Unverified (Hidden) | Cannot execute/test ARM64 ELF binaries on x86_64 CI or Robolectric; requires physical ARM64 JNI packaging under Android 16 W^X rules before enabling. |
| **LuckyChess** | 2.0 | GPL-3.0 | Rust desktop releases (Linux/macOS/Windows) | None / tiny NN | ~48 MB | No | Incompatible | No prebuilt WASM/Android release and Rust `wasm-pack` is not installed. |
| **Maia-2** | 1.0.3 (`maia2-uci`) | MIT | Rust + native ONNX Runtime (x86_64) | `maia2.onnx` (~90 MB) | ~350 MB | No | Incompatible | Requires native ONNX Runtime + 90 MB external weights not feasible inside WebView WASM. |
| **Leela Chess Zero (Lc0)** | 0.33.0-rc0 | GPL-3.0 | Standalone OEX Android APK (`lc0-v0.33.0-rc0-android.apk`) | External PB/ONNX weights (25–120 MB) | ~420 MB | No | Incompatible | Distributed as standalone OEX engine with native BLAS/OpenCL + large external neural weights. |
