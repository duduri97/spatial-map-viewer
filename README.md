# spatial-map-viewer (`v1.0.0`)

[![Deploy to GitHub Pages](https://github.com/duduri97/spatial-map-viewer/actions/workflows/deploy.yml/badge.svg)](https://github.com/duduri97/spatial-map-viewer/actions/workflows/deploy.yml)
[![Vitest 28/28 + Playwright E2E](https://img.shields.io/badge/Tests-28%2F28_Vitest_%2B_Playwright_E2E-10b981)](https://github.com/duduri97/spatial-map-viewer/actions)
![Stack](https://img.shields.io/badge/OpenLayers_10_%2B_CesiumJS-TypeScript_%C2%B7_Vite-4f46e5)

**OpenLayers 2D 지도와 CesiumJS 3D 지형·건물 장면을 한 화면에서 오가는 브라우저 지도 뷰어입니다.** 서버·API 키·Cesium ion 토큰 없이 정적 페이지만으로 실행됩니다.

- **결과:** 2D↔3D 전환을 3번 왕복해도 화면 중심 오차 `0.01mm` 미만 · 외부 지도 요청 `0건`(기본 바탕) · Vitest `28/28` + Playwright E2E
- **바로 보기:** [라이브 데모 · 2D](https://duduri97.github.io/spatial-map-viewer/?from=github) · [3D 지형·건물](https://duduri97.github.io/spatial-map-viewer/?from=github#m=3d) · [2021년 준공 기준 3D](https://duduri97.github.io/spatial-map-viewer/?from=github#m=3d&y=2021)

> **English Overview**: Browser-only 2D/3D map viewer built with **OpenLayers 10 + CesiumJS + TypeScript + Vite**. Runs with **no backend, no API key and no Cesium ion token**: terrain is a `CustomHeightmapTerrainProvider` fed by a synthetic height function, and the ground is a canvas-drawn texture (hillshade, contours, roads, parks). Includes pure-TypeScript `EPSG:4326 / 3857 / 5186` transforms, a **camera conversion that keeps the screen centre and ground scale across 2D ↔ 3D**, a layer stack with order and opacity, length/area measuring in both modes, a built-year timeline for 3D buildings, share links and saved maps.

![2D 지도 · 레이어 시트](docs/preview-2d.png)

![3D 지형·건물 · 연도 타임라인](docs/preview-3d.png)

---

## 기능

| 구분 | 내용 |
| :--- | :--- |
| **통합 검색** | 장소(구·동·공원), 건물 번호, 좌표(`125.62 36.21` 또는 `EPSG:5186` `75900 403000`)를 한 칸에서 찾고 바로 이동 |
| **레이어** | 빠른 칩으로 켜고 끄기, 시트에서 순서(↑/↓)·투명도·카탈로그 추가. 위쪽 레이어가 앞에 그려짐 |
| **2D 도구** | 거리·면적 측정(`ol/sphere`), 점·선·면 메모, 마지막 점 되돌리기(Backspace), PNG 내보내기 |
| **3D 장면** | 지형 높이 배율, 건물 불투명도, 행정경계, 바탕 지도 켜고 끄기. 3D 거리 측정 |
| **연도 타임라인** | 준공 연도 2019~2025 슬라이더와 재생. 해당 연도 신축은 분홍색으로 강조, 연도별 막대 차트 |
| **좌표·축척** | 하단에서 `EPSG:5186 → 4326 → 3857` 좌표 전환, 축척 `1:x` 직접 입력 |
| **공유·저장** | 지도 상태(모드·중심·확대·연도·레이어)를 주소 `#` 뒤에 저장, 브라우저에 지도 12개까지 저장 |
| **모바일** | 760px 이하에서 시트가 아래에서 올라오는 형태로 바뀜 |

## 데이터

**모든 데이터는 코드로 만든 가상 데이터입니다.** 실제 지역·기관·측량 자료가 아닙니다.

- 서해 바다 위(`125.6°E, 36.2°N`)에 만든 가상의 섬 `샘플시`에 9개 구, 36개 동, 도로망, 건물 약 470동, CCTV·소화전·정류장·공원을 시드 난수(`mulberry32`)로 만듭니다. 같은 시드면 항상 같은 결과가 나옵니다.
- 지형은 언덕 두 개를 더한 높이 함수이고, 섬 바깥으로 갈수록 0m로 줄어듭니다.
- `OSM 위치` 바탕은 가상 데이터가 실제 지형과 겹치지 않는다는 것을 보여 주는 참고용입니다. 기본 바탕에서는 외부 타일을 받지 않습니다.

## 구조

```mermaid
flowchart LR
    DATA["sampleData.ts<br/>시드 기반 가상 도시·지형"] --> OL["map2d.ts<br/>OpenLayers 벡터 레이어"]
    DATA --> CES["map3d.ts<br/>Cesium 지형·건물 (지연 로드)"]
    CAM["cameraMath.ts<br/>해상도 ↔ 카메라 거리"] --> OL
    CAM --> CES
    CRS["crs.ts<br/>4326 · 3857 · 5186"] --> UI["main.ts<br/>검색 · 시트 · 도구 · 타임라인"]
    STATE["layerState / viewState<br/>레이어 스택 · 주소 해시 · 저장"] --> UI
    UI --> OL
    UI --> CES
```

- **2D↔3D 카메라:** 2D 해상도(m/px)를 화면 세로 지면 범위로 바꾸고, Cesium 시야각(`fovy`)과 기울기(`-45°`)로 카메라 거리를 구합니다. 3D에서 돌아올 때는 화면 중앙 광선과 지형 높이 함수의 교점을 이분법으로 찾아 같은 중심으로 돌아옵니다.
- **Cesium ion 없이:** `baseLayer: false`로 기본 영상을 끄고, 지형은 `CustomHeightmapTerrainProvider`, 바탕은 캔버스로 그린 `SingleTileImageryProvider`를 씁니다. Cesium 정적 파일은 `vite-plugin-static-copy`로 `dist/cesium/`에 복사합니다.
- **3D는 필요할 때만:** Cesium 묶음(약 4MB)은 3D 버튼을 누를 때 동적 `import()`로 받습니다. 2D 첫 화면은 약 410KB입니다.

## 실행

```bash
npm ci
npm run dev        # http://localhost:5173
npm test           # Vitest 28개
npm run build      # tsc + vite build → dist/
```

E2E 확인(빌드 뒤):

```bash
npm install --no-save playwright && npx playwright install chromium
npx vite preview --host 127.0.0.1 --port 4173 --strictPort &
node e2e/smoke.mjs
```

## 테스트 범위

- **좌표:** `EPSG:5186` 원점, 4326↔5186↔3857 왕복, 자오선 호 길이를 심프슨 적분으로 따로 계산해 비교
- **데이터:** 같은 시드 결정성, 건물이 자기 구 안에 있는지, 해안선이 지형 감쇠 범위 밖에 있는지
- **카메라:** 2D→3D→2D 왕복, 거리 제한, 각도 정규화
- **상태:** 레이어 순서·투명도·직렬화, 주소 해시 왕복과 빈 값 처리, 저장 지도 개수 제한
- **E2E:** 검색→정보 카드, 칩 토글, 3D 진입, 연도 필터, 2D↔3D 중심 유지, 375px 가로 넘침 없음, 페이지 오류·ion 요청 0건

## 라이선스

MIT. 지도 라이브러리는 [OpenLayers](https://openlayers.org/)(BSD-2), [CesiumJS](https://cesium.com/platform/cesiumjs/)(Apache-2.0)를 씁니다. `OSM 위치` 바탕을 켰을 때만 © OpenStreetMap contributors 타일을 받습니다.
