# Offline OCR runtime

These are unmodified browser assets from `tesseract.js@7.0.0`, `tesseract.js-core@7.0.0` and `@tesseract.js-data/eng@1.0.0`. Use the LSTM-only browser core and the `4.0.0_best_int` English model. Keeping the assets here lets the static site load them from its own origin and cache them for offline recognition.

The OCR packages use the Apache 2.0 license. The English model originates from Tesseract's Apache-licensed trained data. The data package wrapper is MIT licensed. The bundled JavaScript notices are included alongside the original licenses.

| Asset | SHA-256 |
|---|---|
| `tesseract.min.js` | `000c27d9cd0def655f77b36c72a389c0ab13793aa31cb4d7aab56d09c0afbc7e` |
| `worker.min.js` | `576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d` |
| `tesseract-core-lstm.wasm.js` | `eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680` |
| `eng.traineddata.gz` | `45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91` |

[Tesseract.js](https://github.com/naptha/tesseract.js) · [Tesseract.js core](https://github.com/naptha/tesseract.js-core) · [English data packaging](https://github.com/naptha/tessdata)
