# Third-party notices

다른 오픈소스 프로젝트에서 가져온 코드를 기록한다. 코드를 가져온 세션이 같은 PR에서 줄을 추가한다.

| 가져온 위치 | 원본 프로젝트 | 원본 경로 | 커밋 | 라이선스 | 고친 내용 |
|---|---|---|---|---|---|
| `packages/ui/src/components/ui`, `packages/ui/src/hooks`, `packages/ui/src/lib/highlighter.tsx` | shadcn/ui (base-nova 스타일, shadcn CLI 4.23.1로 받음) | 레지스트리 `base-nova` 전체 | 레지스트리 배포본 2026-11-27 | MIT | `cn` import 경로, overlay와 slider thumb 색을 토큰으로 교체 |
| packages/editor/src/extensions.ts | [jin-su-choi/markdown-editor](https://github.com/jin-su-choi/markdown-editor) | components/tiptap-templates/notion-like/notion-like-editor.tsx | a4de5f0beb198fabe68540e85c040cf8912679fb | 사용자 소유 구성 및 MIT Tiptap 의존성 | 공개 StarterKit, Placeholder, TableKit, TaskItem 구성을 마크다운 저장용 확장과 조합했다. |
| patches/pi-ai-0.74.2-responses-terminal.patch | [pi-mono](https://github.com/earendil-works/pi-mono) | @earendil-works/pi-ai/dist/providers/openai-responses{,-shared}.js | npm 0.74.2 | MIT | Responses 스트림 종료 이벤트를 확인한다. |
| apps/local/src/pi/edit-diff.ts | [pi-mono](https://github.com/earendil-works/pi-mono) | packages/coding-agent/src/core/tools/edit-diff.ts | 8b57630bc91a0c8f18ad3dcfa8fcf0f67623d780 (v0.74.2) | MIT | 일치 찾기와 바꾸기 함수만 남기고 미리 보기 Diff 함수를 뺐다. strict 인덱스 검사에 맞게 반복문을 고쳤다. |
| apps/local/src/pi/coding-tools.ts의 도구 이름·매개변수·설명 | [pi-mono](https://github.com/earendil-works/pi-mono) | packages/coding-agent/src/core/tools/{read,bash,grep,find,ls,edit,write}.ts | 8b57630bc91a0c8f18ad3dcfa8fcf0f67623d780 (v0.74.2) | MIT | 실행부는 Work System의 승인 카드와 작업 기록에 맞춰 새로 썼다. |
| apps/local/src/pi-turn.ts의 모델 호출 재시도(transientFailure, 횟수와 대기) | [pi-mono](https://github.com/earendil-works/pi-mono) | packages/coding-agent/src/core/agent-session.ts의 _isRetryableError, _handleRetryableError | 8b57630bc91a0c8f18ad3dcfa8fcf0f67623d780 (v0.74.2) | MIT | 오류 판별 정규식과 기본값(3회, 2초부터 두 배)을 가져왔다. 사용 한도 소진은 재시도하지 않고, 재시도 알림은 작업 기록의 error 알림으로 남긴다. |
| apps/local/src/pi-turn.ts의 update_plan 도구 스키마 | [openai/codex](https://github.com/openai/codex) | codex-rs/core/src/tools/handlers/plan.rs | 스키마 모양만 참고 | Apache-2.0 | 코드는 가져오지 않았다. |
| packages/markdown/src/math-syntax.ts | [micromark-extension-math](https://github.com/micromark/micromark-extension-math) 3.1.0 | dev/lib/math-text.js | npm 배포본 3.1.0 | MIT | 한 개의 `$`로 여는 인라인 수식을 상세 기획 11의 규칙(여는 `$` 뒤 공백 금지, 앞 글자가 영숫자가 아님, 닫는 `$` 뒤 영숫자 금지)으로 판정하도록 고쳤다. |
| apps/local/src/pi/apply-patch.ts | [openai/codex](https://github.com/openai/codex) | codex-cli/src/utils/agent/apply-patch.ts, codex-cli/src/parse-apply-patch.ts의 상수 | 77347d268d96a528f8e1bc3bb3937fd65dd11d11 | Apache-2.0 | 파서와 patch_to_commit만 남기고 파일 입출력·CLI·assemble_changes를 뺐다. enum을 상수 객체로, non-null 단언을 기본값으로 바꿨다. |

## Pele 1.13.0

`packages/markdown`에서 [Pele](https://github.com/obsidianmd/pele)를 Mermaid 렌더러 의존성으로 사용한다. 아래는 npm 배포본의 라이선스다.

```text
MIT License

Copyright (c) 2026 kepano

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

The reset icon of the zoom controls is "rotate-ccw" from Lucide v1.14.0
(https://lucide.dev), under the ISC License:

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

## gemoji 8.1.0

`packages/markdown`에서 [gemoji](https://github.com/wooorm/gemoji/tree/95b8d4669ce0b67ad6cfe09632c0515b9b0e01e2)의 `nameToEmoji`를 단축코드 매핑에 사용한다. 아래는 npm 배포본의 라이선스다.

```text
(The MIT License)

Copyright (c) 2014 Titus Wormer <tituswormer@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Evidence Metric View

서버의 Metric View YAML 판정은 Evidence의 `core/src/metrics/metric-schema.ts`와 `core/src/metrics/compile-metric.ts`를 참고했다. 원본의 기준 커밋은 `6477473d93a7bca00e577995c2a15c0f99b7ed4c`이다. [Evidence 소스 및 라이선스](https://github.com/evidence-dev/evidence/tree/6477473d93a7bca00e577995c2a15c0f99b7ed4c)

```text
MIT License

Copyright (c) 2026 Evidence

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Leaflet 1.9.4

`packages/markdown`의 geojson·topojson 지도 블록이 [Leaflet](https://github.com/Leaflet/Leaflet)을 지도 렌더러 의존성으로 쓴다. 아래는 npm 배포본의 라이선스다.

```text
BSD 2-Clause License

Copyright (c) 2010-2023, Volodymyr Agafonkin
Copyright (c) 2010-2011, CloudMade
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## three.js 0.187.0

`packages/markdown`의 stl 3D 블록이 [three.js](https://github.com/mrdoob/three.js)와 배포본의 `examples/jsm/loaders/STLLoader.js`, `examples/jsm/controls/OrbitControls.js`를 의존성으로 쓴다. 아래는 npm 배포본의 라이선스다.

```text
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## topojson-client 3.1.0

`packages/markdown`의 topojson 지도 블록이 [topojson-client](https://github.com/topojson/topojson-client)로 TopoJSON을 GeoJSON으로 바꾼다. 아래는 npm 배포본의 라이선스다.

```text
Copyright 2012-2019 Michael Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## world-atlas 2.0.2

`packages/markdown`의 지도 블록이 [world-atlas](https://github.com/topojson/world-atlas)의 `land-110m.json`을 배경 육지 윤곽으로 쓴다. 원 데이터는 공개 도메인인 [Natural Earth](https://www.naturalearthdata.com/)다. 아래는 npm 배포본의 라이선스다.

```text
Copyright 2013-2019 Michael Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## obsidian-bases-parser 0.5.1

`packages/markdown`의 base 블록과 .base 임베드가 [@type32/obsidian-bases-parser](https://www.npmjs.com/package/@type32/obsidian-bases-parser)로 Obsidian Bases 정의를 읽고 실행한다. 아래는 npm 배포본의 라이선스다.

```text
MIT License

Copyright (c) 2024

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Node.js v22.18.0 (macOS desktop runtime)

The desktop distribution includes Node.js from [nodejs/node at c9ff1aec](https://github.com/nodejs/node/tree/c9ff1aecf268802fc29272c93aaa4b0691c7c6d8). The Work System patch to `lib/os.js` defers OS information lookup until requested and reports permission errors through Node's existing system-error path. The source archive checksum and patch are in `ops/node`. Node.js is MIT-licensed and includes separately licensed dependencies. The desktop bundle distributes the upstream LICENSE as `NODE-LICENSE`.
