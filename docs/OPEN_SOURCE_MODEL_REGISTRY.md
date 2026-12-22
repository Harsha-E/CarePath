# Open-Source Model Registry — Hospital Floor-Plan Intelligence Pipeline

**Status:** Initial License Audit & Adapter Baseline (2026-12-22)  
**Policy:** Mandatory commercial-use compliance for multi-hospital SaaS. No non-commercial (`CC BY-NC*`), strong-copyleft (`GPL-3.0`, `AGPL-3.0`), or research-only weights may enter production without explicit written licensing clearance.

---

## 1. Ingestion Routing Policy (Deterministic First)

| Input Format (`facility.schema.json`) | Primary Path | ML Invocation |
| --- | --- | --- |
| `dxf` | Deterministic (`ezdxf`) | Only for optional room-label normalization / ambiguous block classification |
| `svg` | Deterministic (`svgelements` / `svgpathtools`) | Only for optional ambiguous path/symbol classification |
| `pdf_vector` | Deterministic (`pdfplumber` / `pdfminer.six` + `pypdfium2`) | Only when vector layer is missing or flattened |
| `pdf_raster` | Rasterize via `pypdfium2` -> Geometry + ML adapter | **Yes** (segmentation, opening/symbol detection, OCR, vectorization) |
| `png`, `jpg` | Geometry (`opencv-python-headless` / `scikit-image`) + ML adapter | **Yes** (segmentation, opening/symbol detection, OCR, vectorization) |

> **Canonical Schema Isolation:** All parsers and ML models sit behind adapters in [`worker/adapters/`](file:///d:/Harsha/WebDev/GVP'26/worker/adapters/base.py) that emit canonical `Wall`, `Space`, `Opening`, `POI`, and `Provenance` records matching [`contracts/v1/facility.schema.json`](file:///d:/Harsha/WebDev/GVP'26/contracts/v1/facility.schema.json) without modifying the schema.

---

## 2. Registry Matrix

> **License Separation Legend:** Every candidate is audited across **Code**, **Pretrained Weights**, **Training Dataset**, and **Key Transitive Dependencies**.  
> **Commercial-Use Status:**  
> - `APPROVED` — Permissive (MIT / Apache-2.0 / BSD / CC BY 4.0) across code, weights, and data; safe for commercial SaaS with attribution.  
> - `CONDITIONAL` — Safe for commercial SaaS if distribution/linking/dependency rules are satisfied (e.g., LGPL dynamic linking, or permissive architecture requiring commercial training data).  
> - `REJECTED_NC` — Blocked by Non-Commercial (`CC BY-NC*`) dataset or derived weights.  
> - `REJECTED_COPYLEFT` — Blocked by `GPL`/`AGPL` copyleft license without a commercial license.  
> - `REVIEW_REQUIRED` — License terms not yet verified sufficiently for commercial sign-off.

| ID | Component / Repository | Model / Checkpoint | Task | Code License | Weights License | Dataset License | Key Dependency Notes | Commercial Status | Integration Status | Benchmark Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `parser-ezdxf` | [`mozman/ezdxf`](https://github.com/mozman/ezdxf) | N/A (deterministic) | DXF CAD parsing | MIT | N/A | N/A | Standard pure-Python/optional Cython | `APPROVED` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `parser-svgelements` | [`meerk40t/svgelements`](https://github.com/meerk40t/svgelements) | N/A (deterministic) | SVG geometry parsing | MIT | N/A | N/A | Pure Python | `APPROVED` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `parser-svgpathtools` | [`mathandy/svgpathtools`](https://github.com/mathandy/svgpathtools) | N/A (deterministic) | SVG path/Bézier analysis | MIT | N/A | N/A | `numpy`, `scipy` (BSD) | `APPROVED` | Candidate (optional) | `PENDING_HOSPITAL_CORPUS` |
| `parser-pdfminer` | [`pdfminer/pdfminer.six`](https://github.com/pdfminer/pdfminer.six) | N/A (deterministic) | Vector PDF layout/text | MIT | N/A | N/A | `cryptography` (Apache-2.0/BSD) | `APPROVED` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `parser-pdfplumber` | [`jsvine/pdfplumber`](https://github.com/jsvine/pdfplumber) | N/A (deterministic) | Vector PDF lines/rects/tables | MIT | N/A | N/A | Built on `pdfminer.six` (MIT) | `APPROVED` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `parser-pypdfium2` | [`pypdfium2-team/pypdfium2`](https://github.com/pypdfium2-team/pypdfium2) | N/A (deterministic) | PDF rendering / rasterization | Apache-2.0 / BSD-3-Clause | N/A | N/A | Bundles PDFium (BSD-style) | `APPROVED` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `geom-shapely` | [`shapely/shapely`](https://github.com/shapely/shapely) | N/A (geometry) | Polygon ops, room-region extraction, topology | BSD-3-Clause | N/A | N/A | Links `GEOS` (**LGPL-2.1+**) — keep dynamically linked | `CONDITIONAL` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `geom-opencv` | [`opencv/opencv-python`](https://github.com/opencv/opencv-python) (`opencv-python-headless`) | N/A (geometry/CV) | Morphological cleanup, Hough lines, contours | Apache-2.0 / MIT (wrapper) | N/A | N/A | Core OpenCV BSD-3-Clause; audit bundled codecs if redistributing | `APPROVED` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `geom-networkx` | [`networkx/networkx`](https://github.com/networkx/networkx) | N/A (graph) | Nav-graph connectivity & corridor topology | BSD-3-Clause | N/A | N/A | Pure Python | `APPROVED` | Declared in `pyproject.toml` (`worker`) | `PENDING_HOSPITAL_CORPUS` |
| `geom-skimage` | [`scikit-image/scikit-image`](https://github.com/scikit-image/scikit-image) | N/A (geometry/CV) | Skeletonization, wall centerline extraction | BSD-3-Clause / BSD-2-Clause | N/A | N/A | `numpy`, `scipy` (BSD) | `APPROVED` | Candidate (recommended) | `PENDING_HOSPITAL_CORPUS` |
| `geom-pyclipper` | [`fonttools/pyclipper`](https://github.com/fonttools/pyclipper) | N/A (geometry) | Polygon offsetting & boolean ops | MIT | N/A | N/A | Bundles Clipper C++ (**BSL-1.0**, permissive) | `APPROVED` | Candidate (optional) | `PENDING_HOSPITAL_CORPUS` |
| `vec-vtracer` | [`visioncortex/vtracer`](https://github.com/visioncortex/vtracer) | N/A (algorithmic) | Raster-to-SVG vector conversion | MIT / Apache-2.0 | N/A | N/A | Rust binary / Python wheel | `APPROVED` | Candidate (recommended for raster→vector) | `PENDING_HOSPITAL_CORPUS` |
| `vec-potrace` | `potrace` / `potracer` / `pypotrace` | N/A (algorithmic) | Binary raster-to-vector tracing | **GPL-2.0+** | N/A | N/A | Strong copyleft unless dual-licensed commercially | `REJECTED_COPYLEFT` | **DO NOT INTEGRATE** | `SKIPPED_LICENSE` |
| `vec-floorplantransformation` | [`art-programmer/FloorplanTransformation`](https://github.com/art-programmer/FloorplanTransformation) | Official pretrained checkpoint | Raster-to-vector floor-plan conversion | MIT | Unclear / trained on research data | Research-only dataset heritage (not cleared for SaaS) | Legacy PyTorch/TF deps | `CONDITIONAL` (code only) / `REJECTED_NC` (weights) | Code pattern reference only; **do not ship weights** | `SKIPPED_WEIGHTS_LICENSE` |
| `seg-cubicasa5k` | [`CubiCasa/CubiCasa5k`](https://github.com/CubiCasa/CubiCasa5k) | Official CubiCasa5k checkpoint | Raster floor-plan segmentation | Check repo (varies) | Derived from CC BY-NC 4.0 | **CC BY-NC 4.0** | — | `REJECTED_NC` | **DO NOT INTEGRATE** without commercial license from CubiCasa | `SKIPPED_LICENSE` |
| `seg-floorplan-to-3d` | [`Yytsi/floorplan-to-3d`](https://github.com/Yytsi/floorplan-to-3d) | `Yytsi/floorplan-to-3d-walls` (`best.safetensors`) | 4-class floor/wall/door/window segmentation | Check repo | Derived from **CubiCasa5k (CC BY-NC 4.0)** | **CubiCasa5k (CC BY-NC 4.0)** | ResNet-34 UNet | `REJECTED_NC` | **DO NOT INTEGRATE** | `SKIPPED_LICENSE` |
| `seg-deepfloorplan` | [`zlzeng/DeepFloorplan`](https://github.com/zlzeng/DeepFloorplan) & `zcemycl/TF2DeepFloorplan` | Official checkpoints | Wall/opening/room segmentation | **GPL-3.0** | **GPL-3.0** / research dataset | Research datasets | Legacy TF1/TF2 | `REJECTED_COPYLEFT` | **DO NOT INTEGRATE** | `SKIPPED_LICENSE` |
| `seg-sam2` | [`facebookresearch/sam2`](https://github.com/facebookresearch/sam2) | `sam2.1_hiera_*` | Promptable/zero-shot region & room-mask refinement | Apache-2.0 | Apache-2.0 | SA-V / Meta terms (Apache-2.0 released weights) | PyTorch (BSD-3-Clause); GPU recommended | `APPROVED` | Candidate (assisted segmentation adapter) | `PENDING_HOSPITAL_CORPUS` |
| `det-yolov8-ultralytics` | [`ultralytics/ultralytics`](https://github.com/ultralytics/ultralytics) | YOLOv8* (and derivatives: `tharUmesh`, `sanatladkat`, `Ayushkumawat`) | Wall/door/window/symbol detection | **AGPL-3.0** | **AGPL-3.0** (unless Enterprise License) | Often CubiCasa5k (**CC BY-NC 4.0**) | Requires paid Enterprise License for closed-source SaaS | `REJECTED_COPYLEFT` | **DO NOT INTEGRATE** | `SKIPPED_LICENSE` |
| `det-rtdetr` | [`lyuwenyu/RT-DETR`](https://github.com/lyuwenyu/RT-DETR) (Baidu, Apache-2.0 impl — **not** Ultralytics wrapper) | Base COCO pretrained checkpoint | Object detection architecture for walls/doors/windows/symbols | Apache-2.0 | Apache-2.0 (base); fine-tune on licensed data | Base COCO (check subset); custom licensed fine-tune required | PyTorch / ONNX Runtime (MIT) | `CONDITIONAL` (requires fine-tuning on licensed floor-plan data) | Recommended commercial detector architecture | `PENDING_HOSPITAL_CORPUS` |
| `det-kirie123` | `kirie123/floor-plan-element-detection` | Custom checkpoints | Wall/door/window/column detection | Unverified | Unverified | Unverified | ResNet50+FPN / DINOv3+STA | `REVIEW_REQUIRED` | Do not adopt until license/dataset audit completed | `SKIPPED_UNVERIFIED` |
| `ocr-paddleocr` | [`PaddlePaddle/PaddleOCR`](https://github.com/PaddlePaddle/PaddleOCR) | PP-OCRv4/v5 mobile/server | Room code, label & legend OCR | Apache-2.0 | Apache-2.0 | Apache-2.0 released models | ONNX Runtime (MIT) deployment recommended | `APPROVED` | Candidate (OCR adapter for raster labels) | `PENDING_HOSPITAL_CORPUS` |

---

## 3. Training & Fine-Tuning Dataset Audit (Item #8)

| ID | Dataset | Format / Content | License | Commercial Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `ds-cubicasa5k` | CubiCasa5k | 5,000 raster/SVG residential plans | **CC BY-NC 4.0** | `REJECTED_NC` | Requires paid commercial agreement with CubiCasa before use |
| `ds-floorplancad` | FloorPlanCAD | 15,000+ CAD SVG plans (residential + commercial) | **CC BY-NC 4.0** | `REJECTED_NC` | Non-commercial restriction; creator noted project shutdown |
| `ds-resplan` | ResPlan | 17,000 vector-graph residential plans | **CC BY-NC-SA 4.0** | `REJECTED_NC` | Both Non-Commercial and ShareAlike apply |
| `ds-benikm91-synth` | `benikm91/synthetic-floorplans-for-transcription` | Large-scale synthetic plans w/ walls, doors, windows | **CC BY 4.0** | `APPROVED` | Commercial use allowed with attribution; pre-training candidate |
| `ds-epsap-synth` | EPSAP 2,500 Synthetic Floor Plans (Figshare) | 2,500 synthetic plans (wall/opening + room seg masks) | **CC BY 4.0** | `APPROVED` | Commercial use allowed with attribution; residential typology (domain gap to hospitals) |
| `ds-floorset` | `IntelLabs/FloorSet` | 2M synthetic layout tensors (chip/SoC focus) | Verify repo license | `REVIEW_REQUIRED` | Targeted at physical chip layout, not architectural hospital symbols |
| `ds-resbim` | `RogerLiang0725/ResBIM` | 1,000+ synthetic BIM + 2D plans | Verify repo license | `REVIEW_REQUIRED` | Verify exact license file before commercial ingestion |
| `ds-internal-hospital` | **Recommended:** Synthetic Hospital CAD-to-Raster + Consented Hospital Plans | Domain-accurate hospital corridors, double doors, elevators, stairs, ramps, signage | Internal / Consented DPA | `APPROVED` | Primary path to close the residential-to-hospital domain gap |

---

## 4. Recommended Commercially Safe Architecture

Because **no off-the-shelf pretrained floor-plan segmentation/detection checkpoint was found with verified commercial-use rights across code, weights, and training data**, the compliant strategy is:

1. **Structured files (`dxf`, `svg`, `pdf_vector`):** Process deterministically with `ezdxf`, `svgelements`/`svgpathtools`, `pdfplumber`/`pdfminer.six`, and `pypdfium2` (all MIT/Apache-2.0/BSD).
2. **Geometry & topology:** Extract rooms, wall centerlines, polygons, and nav-graph connectivity using `shapely` (BSD + LGPL-2.1 dynamic `GEOS`), `opencv-python-headless` (Apache-2.0/BSD), `scikit-image` (BSD), and `networkx` (BSD).
3. **Raster-to-vector conversion:** Use `vtracer` (MIT/Apache-2.0) — explicitly exclude `potrace`/`potracer` (GPL-2.0+).
4. **Raster OCR (room codes/labels):** Use `PaddleOCR` (Apache-2.0), optionally exported to ONNX Runtime (MIT).
5. **Raster ML segmentation & symbol detection:** Use permissive architectures behind replaceable adapters:
   - `RT-DETR` (Apache-2.0 Baidu implementation) for wall/door/window/stair/elevator symbol detection, **fine-tuned** on CC BY 4.0 synthetic data + consented hospital CAD-to-raster renderings.
   - `SAM 2` (Apache-2.0) for human-in-the-loop/assisted room-region refinement.
   - Never ship `CubiCasa5k`, `FloorPlanCAD`, `ResPlan`, `DeepFloorplan`, or `Ultralytics YOLOv8` (AGPL-3.0) weights without explicit written commercial clearance.

---

## 5. Benchmark Protocol & Recording

Candidate adapters are evaluated against representative hospital floor plans using [`worker/benchmark/harness.py`](file:///d:/Harsha/WebDev/GVP'26/worker/benchmark/harness.py). Every benchmark run records:

- **Accuracy metrics:** Wall IoU / F1, Opening (door/double_door/sliding_door/emergency_exit) precision & recall, Space polygon IoU, OCR room-code exact match.
- **Failure cases:** Missed double doors, double-line walls merged as rooms, curved/angled corridors, low-DPI scanned blueprints, overlapping annotations/furniture.
- **Performance:** Wall-clock inference time (`ms/floor`), peak RAM/VRAM (`MB`), CPU/GPU hardware descriptor.
- **License gate:** Verified `commercial_use_status` copied directly from [`worker/registry/model_registry.json`](file:///d:/Harsha/WebDev/GVP'26/worker/registry/model_registry.json).

> **Current Benchmark State:** All approved/conditional candidates are marked `PENDING_HOSPITAL_CORPUS` because this workspace currently contains synthetic JSON fixtures (`fixtures/mock-hospital/valid/*.json`) and no ground-truth raster hospital floor-plan corpus (`.png`/`.jpg`/`.pdf_raster`) yet.
