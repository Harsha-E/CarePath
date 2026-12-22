# CarePath

Accessible Hospital Digitization & Zero-Hardware 2.5D Indoor Navigation Platform.

## Features
- Upload hospital floor plans (`.dxf`, `.svg`, `.pdf`, `.png`, `.jpg`)
- Deterministic parsing & geometry extraction (`ezdxf`, `svgelements`, `pdfplumber`, `pypdfium2`, `OpenCV`, `Shapely`, `NetworkX`)
- Interactive 2D validation & correction editor with blocking publish gate
- Procedural **Three.js 2.5D** hospital viewer (isometric, top-down, 360° turnaround, multi-floor switching)
- Client-side weighted **step-free A\*** navigation (elevators & ramps)
- Immutable versioned publish bundles with SHA-256 checksums and printable QR anchors
- Mobile positioning core (`carepath/cp2/`) with 3D IMU heading fusion & QR relocalization

## Demo Accounts
| Role | Email | Password |
| :--- | :--- | :--- |
| **Admin** | `admin@gmail.com` | `demo-password` |
| **Hospital Editor** | `hospital@gov.in` | `demo-password` |

*(When registering a new cloud account via Firebase Auth, any 6+ character password works. In local fallback mode, any 6+ character password signs in.)*

## Local Development

### 1. Python Geometry Worker
```powershell
python -m uvicorn worker.server:app --host 127.0.0.1 --port 8000 --reload
```

### 2. CarePath Web Portal
```powershell
cd apps/portal
npm install
npm run dev
```
Open `http://localhost:5173`.

## Verification Suites
```powershell
npm run contracts:validate
node --experimental-strip-types carepath/cp2/cp2.test.ts
python contracts/python/validate.py
python -m pytest worker/tests/test_pipeline.py -v
cd apps/portal && npm test && npm run build
```
