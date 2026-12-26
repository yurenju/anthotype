import { createDiagnostics } from './diagnostics.ts';
import { Editor, type State } from './editor.ts';
import type { Backend } from './engine.ts';
import { defaultParams, type Params } from './params.ts';
import { runSoak, SOAK_MS, type SoakResult, savedSoak } from './soak.ts';

const element = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} is missing in index.html`);
  return found as T;
};

const fileInput = element<HTMLInputElement>('file');
const resetButton = element<HTMLButtonElement>('reset');
const exposure = element<HTMLInputElement>('exposure');
const temperature = element<HTMLInputElement>('temperature');
const tint = element<HTMLInputElement>('tint');
const soakButton = element<HTMLButtonElement>('soak');
const message = element('message');
const soakStatus = element('soak-status');
const backendInputs = [...document.querySelectorAll<HTMLInputElement>('input[name=backend]')];

const BACKEND_NAMES: Record<Backend, string> = { webgpu: 'WebGPU', webgl2: 'WebGL2' };
const ERROR_TEXTS: Record<string, string> = {
  RAW_UNSUPPORTED: '不支援這個檔案。請選相機或手機拍的 RAW。',
  RAW_SENSOR_UNSUPPORTED: '這個階段還不支援這種感光元件，例如 Fujifilm 的 X-Trans。',
  RAW_CORRUPT: '檔案內容損壞，讀不出照片。',
  IMAGE_TOO_LARGE: '照片超過這台裝置能處理的大小。',
  GPU_UNAVAILABLE: '這台裝置不能用這個後端。',
  GPU_DEVICE_LOST: '顯示卡中斷，重建也沒有成功。請重新整理頁面。',
  GPU_OUT_OF_MEMORY: '顯示卡記憶體不夠。',
};

let soak: SoakResult | null = savedSoak();
let soakControl: AbortController | null = null;

const editor = new Editor(element('view'), render);

function render(state: State): void {
  const { photo, params, gpu, busy, error } = state;
  element('hint').hidden = photo !== null || state.gpu === null || busy;

  const text = error && (ERROR_TEXTS[error.code] ?? '發生沒有預期的錯誤。');
  message.hidden = !error && !busy;
  message.textContent = error ? `${text}（${error.code}：${error.message}）` : '處理中…';

  const ready = photo !== null && !soakControl;
  element<HTMLFieldSetElement>('sliders').disabled = !ready;
  resetButton.disabled = !ready;
  fileInput.disabled = busy || soakControl !== null;
  const custom = params.whiteBalance.mode === 'custom' ? params.whiteBalance : null;
  const light = custom ?? {
    temperature: photo?.asShotTemperature ?? 5500,
    tint: photo?.asShotTint ?? 0,
  };
  exposure.value = String(params.exposure);
  temperature.value = String(light.temperature);
  tint.value = String(light.tint);
  const signed = (value: number, digits: number) =>
    `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;
  element('exposure-value').textContent = signed(params.exposure, 2);
  element('temperature-value').textContent = `${Math.round(light.temperature)} K`;
  element('tint-value').textContent = signed(Math.round(light.tint), 0);

  for (const input of backendInputs) {
    // While switching, the choice stays where the user put it.
    if (!busy) input.checked = input.value === gpu?.backend;
    input.disabled = busy || soakControl !== null;
  }
  const speed = state.updateRate ? `每秒 ${state.updateRate.perSecond} 次` : '';
  const backend = gpu ? BACKEND_NAMES[gpu.backend] : '沒有後端';
  element('summary').textContent = [backend, photo?.model, speed].filter(Boolean).join(' · ');
  if (element<HTMLDetailsElement>('details').open) renderFacts(state);

  soakButton.disabled = photo === null || busy;
  soakButton.textContent = soakControl ? '停止測試' : '開始 5 分鐘測試';
  renderSoak();
}

function renderFacts({ gpu, photo, timings, updateRate, deviceLosses }: State): void {
  const facts: [string, string | undefined][] = [
    ['顯示卡', gpu?.name],
    ['相機', photo ? `${photo.make} ${photo.model}` : undefined],
    ['尺寸', photo ? `${photo.width} × ${photo.height}` : undefined],
    ['解碼', timings ? `${timings.decodeMs} ms` : undefined],
    ['算圖準備', timings ? `${timings.prepareMs} ms` : undefined],
    ['每秒更新', updateRate ? `${updateRate.perSecond} 次` : undefined],
    ['最長停頓', updateRate ? `${updateRate.longestGapMs} ms` : undefined],
    ['顯示卡中斷', deviceLosses ? `${deviceLosses} 次` : undefined],
    ['提醒', photo?.warnings.join('；') || undefined],
    ['版本', __COMMIT__],
  ];
  element('facts').replaceChildren(
    ...facts.flatMap(([name, value]) => {
      if (!value) return [];
      const [term, description] = [document.createElement('dt'), document.createElement('dd')];
      term.textContent = name;
      description.textContent = value;
      return [term, description];
    }),
  );
}

function renderSoak(): void {
  soakStatus.hidden = !soak;
  if (!soak) return;
  const clock = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  const progress = `${clock(soak.elapsedMs)} / ${clock(soak.durationMs)}`;
  const state =
    soak.outcome === 'finished'
      ? '測試完成'
      : soak.outcome === 'stopped'
        ? '測試已停止'
        : soakControl
          ? '測試中'
          : '上次測試沒有跑完，頁面在途中被關掉';
  soakStatus.textContent = [
    `${state}：${progress}`,
    `每秒 ${soak.perSecond} 次`,
    `最長停頓 ${soak.longestGapMs} ms`,
    `顯示卡中斷 ${soak.deviceLosses} 次`,
    `錯誤 ${soak.errors.length} 個`,
  ].join('，');
}

async function startSoak(durationMs = SOAK_MS): Promise<SoakResult> {
  soakControl = new AbortController();
  try {
    return await runSoak(editor, durationMs, soakControl.signal, (result) => {
      soak = { ...result };
    });
  } finally {
    soakControl = null;
    render(editor.state);
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  // Lets the same file be chosen again.
  if (file) editor.loadFile(file).finally(() => (fileInput.value = ''));
});
resetButton.addEventListener('click', () => editor.setParams(defaultParams()));
exposure.addEventListener('input', () =>
  editor.setParams({ ...editor.state.params, exposure: exposure.valueAsNumber }),
);
for (const slider of [temperature, tint]) {
  slider.addEventListener('input', () => {
    const { params, photo } = editor.state;
    // The slider that is not moved keeps its exact value.
    const light =
      params.whiteBalance.mode === 'custom'
        ? params.whiteBalance
        : { temperature: photo?.asShotTemperature ?? 5500, tint: photo?.asShotTint ?? 0 };
    const whiteBalance: Params['whiteBalance'] = {
      mode: 'custom',
      temperature: light.temperature,
      tint: light.tint,
      [slider.id]: slider.valueAsNumber,
    };
    editor.setParams({ ...params, whiteBalance });
  });
}
for (const input of backendInputs) {
  input.addEventListener('change', async () => {
    await editor.switchBackend(input.value as Backend);
    // Keeps the choice when the page is opened again.
    const url = new URL(location.href);
    url.searchParams.set('backend', editor.state.gpu?.backend ?? input.value);
    history.replaceState(null, '', url);
  });
}
soakButton.addEventListener('click', () => {
  if (soakControl) soakControl.abort();
  else startSoak();
});
element('copy').addEventListener('click', async () => {
  const text = JSON.stringify(createDiagnostics(editor.state, soak), null, 2);
  const area = element<HTMLTextAreaElement>('diagnostics');
  area.value = text;
  area.hidden = false;
  const button = element('copy');
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = '已複製';
  } catch {
    // The text is on the page now and can be copied by hand.
    area.select();
    button.textContent = '請手動複製';
  }
  setTimeout(() => (button.textContent = '複製診斷資訊'), 2000);
});
element('details').addEventListener('toggle', () => render(editor.state));

/** For browser tests and `pnpm debug:browser`. */
const api = {
  loadFile: (file: Blob) => editor.loadFile(file),
  loadChart: () => editor.loadChart(),
  setParams: (params: Params) => editor.setParams(params),
  switchBackend: (backend: Backend) => editor.switchBackend(backend),
  getState: () => editor.state,
  getDraws: () => editor.draws,
  readPixels: () => editor.readPixels(),
  simulateDeviceLoss: () => editor.simulateDeviceLoss(),
  runSoak: startSoak,
  getDiagnostics: () => createDiagnostics(editor.state, soak),
};
declare global {
  interface Window {
    __anthotype: typeof api;
  }
}
window.__anthotype = api;

const requested = new URLSearchParams(location.search).get('backend');
await editor.start(requested === 'webgpu' || requested === 'webgl2' ? requested : null);
