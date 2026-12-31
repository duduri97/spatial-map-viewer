# 🗺️ 2D·3D 지도 뷰어

[![Deploy](https://github.com/duduri97/spatial-map-viewer/actions/workflows/deploy.yml/badge.svg)](https://github.com/duduri97/spatial-map-viewer/actions/workflows/deploy.yml)

가상의 섬 도시를 **2D 지도(OpenLayers)** 와 **3D 지형·건물(CesiumJS)** 로 오가며 보는 지도 뷰어입니다.
서버도, API 키도, Cesium ion 토큰도 없이 브라우저만으로 돌아가요.

**[▶ 데모 열기](https://duduri97.github.io/spatial-map-viewer/?from=github)** · [3D로 바로 보기](https://duduri97.github.io/spatial-map-viewer/?from=github#m=3d) · [요청 기록 재생](https://duduri97.github.io/spatial-map-viewer/?from=github#m=3d&r=pool) · [10만 동 도시](https://duduri97.github.io/spatial-map-viewer/?from=github#m=3d&city=1)

![3D 지형·건물](docs/preview-3d.png)

## 할 수 있는 것

- 🔍 장소·건물 번호·좌표를 한 칸에서 검색
- 🧭 2D ↔ 3D 전환 — 보던 위치와 축척을 그대로 유지
- 📏 거리·면적 재기, 메모 그리기, PNG로 저장
- 🏗️ 준공 연도 타임라인으로 도시가 자라는 모습 보기
- 🏙️ 가상 건물 10만 동을 3D Tiles로 보기 — 건물을 누르면 용도·층수·준공 연도
- 🛵 서버를 [실제로 측정한 기록](https://github.com/duduri97/spatial-openapi-sdk)을 3D 도시 위에서 재생 — 요청을 누르면 어디서 몇 ms를 썼는지, 고치기 전과 후를 바꿔 가며

![2D 지도](docs/preview-2d.png)

## 건물 10만 동, 6.3초에서 1.2초로

![10만 동 도시](docs/preview-city.png)

| 방법 | 다 그려지기까지 | 가장 오래 멈춘 시간 | JS 메모리 |
|---|---:|---:|---:|
| 건물마다 따로 | 6.3초 | 2.5초 | 1,548MB |
| 한 덩어리로 | 3.7초 | 0.42초 | 41MB |
| **3D Tiles** | **1.2초** | **0.28초** | **26MB** |

재는 방법, 느린 환경의 결과, 3D Tiles가 맞지 않는 경우는 [측정 문서](docs/CITY_3D.md)에 있습니다.

## 실행

```bash
npm ci
npm run dev    # http://localhost:5173
npm test       # Vitest
```

> 지도 속 도시·지형·건물은 모두 코드로 만든 가상 데이터입니다. 재생하는 요청의 시간은 측정값이고, 날아가는 모습만 연출입니다.

`OpenLayers` · `CesiumJS` · `TypeScript` · `Vite` · MIT License
