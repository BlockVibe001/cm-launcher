/* ============================================================
 * feat_weather.js — 更多功能 / 天气
 *
 * 免费数据源（无需 API Key）：
 *   主源 Open-Meteo：地理编码 + 实时 + 逐小时 + 7 日，CORS 开放，渲染层直连。
 *   备源 wttr.in：主源失败时只兜底「今日概况」，因此没有逐小时/多日分类，
 *                分段滑块也会自动隐藏（没有分类就不硬塞滑块）。
 *
 * 视觉只消费全局液态玻璃变量（--panel-a / --glass-blur / --lkg-edge 等），
 * 与设置里的材质、通透度滑杆保持一致；本文件自包含样式，不依赖 feat_more。
 * ============================================================ */
(function () {
  'use strict';

  const PAGE = 'weather';
  const CITY_KEY = 'nebula.weather.city';
  const DEFAULT_CITY = { name: '阜阳', admin1: '安徽', country: '中国', lat: 32.89, lon: 115.81 };
  const CACHE_TTL = 10 * 60 * 1000;
  const cache = new Map();

  /* ---------------- 小工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function loadCity() {
    try {
      const raw = localStorage.getItem(CITY_KEY);
      if (raw) {
        const c = JSON.parse(raw);
        if (c && Number.isFinite(+c.lat) && Number.isFinite(+c.lon) && c.name) return c;
      }
    } catch { /* 忽略损坏的本地存储 */ }
    return Object.assign({}, DEFAULT_CITY);
  }
  function saveCity(c) {
    try { localStorage.setItem(CITY_KEY, JSON.stringify(c)); } catch { /* 隐私模式等忽略 */ }
  }

  function fetchJSON(url, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms || 9000);
    return fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } })
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .finally(() => clearTimeout(timer));
  }

  const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function dayLabel(dateStr, idx) {
    if (idx === 0) return '今天';
    if (idx === 1) return '明天';
    const d = new Date(dateStr + 'T00:00:00');
    return Number.isNaN(d.getTime()) ? dateStr.slice(5) : WD[d.getDay()];
  }
  function fullDateLabel(iso) {
    // current.time 形如 2026-12-19T11:20（城市本地时间）
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return '';
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return `${+m[2]}月${+m[3]}日 ${WD[d.getDay()]}`;
  }

  /* WMO 天气码（Open-Meteo） */
  function wmo(code, night) {
    const c = Number(code);
    if (c === 0) return { t: '晴', i: night ? '🌙' : '☀️' };
    if (c === 1) return { t: '大致晴朗', i: night ? '🌙' : '🌤️' };
    if (c === 2) return { t: '局部多云', i: '⛅' };
    if (c === 3) return { t: '阴', i: '☁️' };
    if (c === 45 || c === 48) return { t: '有雾', i: '🌫️' };
    if (c >= 51 && c <= 57) return { t: '毛毛雨', i: '🌦️' };
    if (c >= 61 && c <= 67) return { t: '有雨', i: '🌧️' };
    if (c >= 71 && c <= 77) return { t: '降雪', i: '🌨️' };
    if (c >= 80 && c <= 82) return { t: '阵雨', i: '🌦️' };
    if (c === 85 || c === 86) return { t: '阵雪', i: '🌨️' };
    if (c >= 95) return { t: '雷阵雨', i: '⛈️' };
    return { t: '多云', i: '🌡️' };
  }

  /* 官方时间串形如 2026-12-19T07:12 → 07:12 */
  function clockOf(iso) {
    const m = String(iso || '').match(/T(\d{2}):(\d{2})/);
    return m ? m[1] + ':' + m[2] : null;
  }

  /* 空气质量分级（用美国 AQI 口径，和国内 App 的观感接近） */
  function aqiLevel(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    if (n <= 50) return { t: '优', c: '#6ee7a8' };
    if (n <= 100) return { t: '良', c: '#a3e635' };
    if (n <= 150) return { t: '轻度污染', c: '#fbbf24' };
    if (n <= 200) return { t: '中度污染', c: '#fb923c' };
    if (n <= 300) return { t: '重度污染', c: '#f87171' };
    return { t: '严重污染', c: '#e879f9' };
  }

  /* WWO 天气码（wttr.in 备用源） */
  function wwo(code) {    const c = Number(code);
    const rain = [176, 263, 266, 281, 284, 293, 296, 299, 302, 305, 308, 311, 314, 317, 320, 353, 356, 359];
    const snow = [179, 182, 185, 227, 230, 323, 326, 329, 332, 335, 338, 350, 362, 365, 368, 371, 374, 377];
    const thunder = [200, 386, 389, 392, 395];
    if (c === 113) return { t: '晴', i: '☀️' };
    if (c === 116) return { t: '局部多云', i: '⛅' };
    if (c === 119) return { t: '多云', i: '☁️' };
    if (c === 122) return { t: '阴', i: '☁️' };
    if ([143, 248, 260].includes(c)) return { t: '有雾', i: '🌫️' };
    if (thunder.includes(c)) return { t: '雷阵雨', i: '⛈️' };
    if (snow.includes(c)) return { t: '降雪', i: '🌨️' };
    if (rain.includes(c)) return { t: '有雨', i: '🌧️' };
    return { t: '多云', i: '🌡️' };
  }

  /* wttr 用的是 WWO 码，转成近似 WMO 码，复用同一套生活建议规则 */
  function wwoToWmo(c) {
    const n = Number(c);
    if (n === 113) return 0;
    if (n === 116) return 1;
    if (n === 119) return 2;
    if (n === 122) return 3;
    if ([143, 248, 260].includes(n)) return 45;
    if ([179, 182, 185, 227, 230, 323, 326, 329, 332, 335, 338, 350, 362, 365, 368, 371, 374, 377].includes(n)) return 71;
    if ([200, 386, 389, 392, 395].includes(n)) return 95;
    if ([176, 263, 266, 281, 284, 293, 296, 299, 302, 305, 308, 311, 314, 317, 320, 353, 356, 359].includes(n)) return 61;
    return 2;
  }

  /* MET Norway 的时间是 UTC；它不返回时区，按经度粗略估算墙钟偏移（中国≈+8） */
  function metWall(iso, offHours) {
    const s = String(iso || '');
    const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : s + 'Z');
    if (Number.isNaN(d.getTime())) return { date: '', hh: 0 };
    const w = new Date(d.getTime() + offHours * 3600000);
    return { date: w.toISOString().slice(0, 10), hh: w.getUTCHours() };
  }

  /* MET 天气符号（symbol_code 关键字）→ 文案 / emoji / 近似 WMO */
  function metInfo(code, night) {
    const s = String(code || '');
    if (s.includes('thunder')) return { t: '雷阵雨', i: '⛈️', wmo: 95 };
    if (s.includes('sleet')) return { t: '雨夹雪', i: '🌨️', wmo: 85 };
    if (s.includes('snow')) return { t: '降雪', i: '🌨️', wmo: 71 };
    if (s.includes('rain')) return { t: '有雨', i: '🌧️', wmo: 61 };
    if (s.includes('fog')) return { t: '有雾', i: '🌫️', wmo: 45 };
    if (s.includes('cloudy') || s.includes('overcast')) return { t: '阴', i: '☁️', wmo: 3 };
    if (s.includes('partlycloudy')) return { t: '局部多云', i: '⛅', wmo: 2 };
    if (s.includes('fair')) return { t: '大致晴朗', i: night ? '🌙' : '🌤️', wmo: 1 };
    if (s.includes('clearsky')) return { t: '晴', i: night ? '🌙' : '☀️', wmo: 0 };
    return { t: '多云', i: '🌡️', wmo: 2 };
  }

  function buildAdvice(d) {
    const tips = [];
    const code = d.code;
    if ((d.pop != null && d.pop >= 60) || [61, 63, 65, 80, 81, 82, 95].includes(code)) {
      tips.push('今天有明显降水，出门记得带伞');
    } else if (d.pop != null && d.pop >= 35) {
      tips.push('可能有零星降水，可备一把伞');
    }
    if (d.min != null && d.min <= 0) tips.push('最低气温在冰点附近，注意保暖，路面可能结冰');
    else if (d.max != null && d.max <= 6) tips.push('天气寒冷，注意添衣保暖');
    if (d.max != null && d.max >= 33) tips.push('高温炎热，注意补水防暑');
    if (d.max != null && d.min != null && d.max - d.min >= 10) tips.push('昼夜温差较大，早晚注意添衣');
    if (d.wind != null && d.wind >= 29) tips.push('风力较大，外出注意防风');
    if ([45, 48].includes(code)) tips.push('有雾，能见度较低，出行放慢速度');
    if (!tips.length) tips.push('天气平稳，适合开窗通风和外出活动');
    return tips.slice(0, 2).join('；') + '。';
  }

  /* ---------------- 数据源 ---------------- */
  async function searchCity(q) {
    const url = 'https://geocoding-api.open-meteo.com/v1/search?count=6&language=zh&name=' + encodeURIComponent(q);
    const j = await fetchJSON(url);
    return Array.isArray(j.results) ? j.results.map((r) => ({
      name: r.name,
      admin1: r.admin1 || '',
      country: r.country || '',
      lat: r.latitude,
      lon: r.longitude,
    })) : [];
  }

  async function fetchOpenMeteo(city) {
    const p = new URLSearchParams({
      latitude: String(city.lat),
      longitude: String(city.lon),
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,pressure_msl',
      hourly: 'temperature_2m,weather_code,precipitation_probability',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,sunrise,sunset',
      timezone: 'auto',
      forecast_days: '7',
    });
    const j = await fetchJSON('https://api.open-meteo.com/v1/forecast?' + p.toString(), 10000);
    if (!j || !j.current || !j.daily) throw new Error('返回数据不完整');

    const cur = j.current;
    const info = wmo(cur.weather_code, cur.is_day);
    const today = {
      max: Math.round(j.daily.temperature_2m_max[0]),
      min: Math.round(j.daily.temperature_2m_min[0]),
      pop: j.daily.precipitation_probability_max ? j.daily.precipitation_probability_max[0] : null,
      uv: j.daily.uv_index_max ? Math.round(j.daily.uv_index_max[0]) : null,
      wind: Math.round(cur.wind_speed_10m),
      code: cur.weather_code,
      sunrise: clockOf(j.daily.sunrise && j.daily.sunrise[0]),
      sunset: clockOf(j.daily.sunset && j.daily.sunset[0]),
    };

    // 从当前小时起取 24 小时
    const hourly = [];
    try {
      const times = j.hourly.time || [];
      let idx = times.findIndex((t) => t.slice(0, 13) === String(cur.time || '').slice(0, 13));
      if (idx < 0) idx = new Date().getHours();
      for (let k = 0; k < 24 && idx + k < times.length; k += 1) {
        const i = idx + k;
        const hh = times[i].slice(11, 13);
        const hourNum = parseInt(hh, 10);
        const night = Number.isFinite(hourNum) && (hourNum >= 19 || hourNum < 6);
        const w = wmo(j.hourly.weather_code[i], night ? 1 : 0);
        hourly.push({
          label: k === 0 ? '现在' : (+hh) + '时',
          temp: Math.round(j.hourly.temperature_2m[i]),
          pop: j.hourly.precipitation_probability ? j.hourly.precipitation_probability[i] : null,
          icon: w.i,
        });
      }
    } catch { /* 逐小时缺失不影响今日 */ }

    const daily = (j.daily.time || []).map((date, i) => {
      const w = wmo(j.daily.weather_code[i], 0);
      return {
        date,
        label: dayLabel(date, i),
        text: w.t,
        icon: w.i,
        max: Math.round(j.daily.temperature_2m_max[i]),
        min: Math.round(j.daily.temperature_2m_min[i]),
        pop: j.daily.precipitation_probability_max ? j.daily.precipitation_probability_max[i] : null,
      };
    });

    return {
      source: 'open-meteo',
      dateLabel: fullDateLabel(cur.time),
      current: {
        temp: Math.round(cur.temperature_2m),
        feels: Math.round(cur.apparent_temperature),
        hum: Math.round(cur.relative_humidity_2m),
        wind: today.wind,
        pressure: Math.round(cur.pressure_msl || 0),
        text: info.t,
        icon: info.i,
      },
      today,
      hourly,
      daily,
      advice: buildAdvice(today),
    };
  }

  /* 空气质量：Open-Meteo 的独立免费接口，和预报并行请求，失败就当没有 */
  async function fetchAirQuality(city) {
    const p = new URLSearchParams({
      latitude: String(city.lat),
      longitude: String(city.lon),
      current: 'pm2_5,pm10,us_aqi,european_aqi',
      timezone: 'auto',
    });
    const j = await fetchJSON('https://air-quality-api.open-meteo.com/v1/air-quality?' + p.toString(), 8000);
    const c = j && j.current;
    if (!c) return null;
    const aqi = c.us_aqi != null ? Math.round(c.us_aqi) : (c.european_aqi != null ? Math.round(c.european_aqi) : null);
    if (aqi == null) return null;
    return {
      aqi,
      level: aqiLevel(aqi),
      pm25: c.pm2_5 != null ? Math.round(c.pm2_5) : null,
      pm10: c.pm10 != null ? Math.round(c.pm10) : null,
    };
  }

  /* 备用源：仅今日概况 */
  async function fetchWttr(city) {
    const j = await fetchJSON(`https://wttr.in/${city.lat},${city.lon}?format=j1&lang=zh`, 10000);
    const c = j.current_condition && j.current_condition[0];
    const w = j.weather && j.weather[0];
    if (!c || !w) throw new Error('备用源数据不完整');
    const info = wwo(c.weatherCode);
    const today = {
      max: Math.round(+w.maxtempC),
      min: Math.round(+w.mintempC),
      pop: null,
      uv: null,
      wind: Math.round(+c.windspeedKmph),
      code: wwoToWmo(c.weatherCode),
    };
    return {
      source: 'wttr',
      dateLabel: '',
      current: {
        temp: Math.round(+c.temp_C),
        feels: Math.round(+c.FeelsLikeC),
        hum: Math.round(+c.humidity),
        wind: today.wind,
        pressure: null,
        text: info.t,
        icon: info.i,
      },
      today,
      hourly: [],
      daily: [],
      advice: buildAdvice(today),
    };
  }

  /* 第二预报源：MET Norway Locationforecast（免费、无需 Key、CORS 开放、全球约 9 天）。
     它不直接给降水概率 / 紫外线 / 日出日落，这些字段留空，UI 自动隐藏对应格子。 */
  async function fetchMet(city) {
    const url = 'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=' +
      encodeURIComponent(city.lat) + '&lon=' + encodeURIComponent(city.lon);
    const j = await fetchJSON(url, 9000);
    const ts = j && j.properties && j.properties.timeseries;
    if (!Array.isArray(ts) || !ts.length) throw new Error('MET 数据不完整');

    const off = Math.round(city.lon / 15);
    const symAt = (p) =>
      (p.data.next_1_hours && p.data.next_1_hours.summary && p.data.next_1_hours.summary.symbol_code) ||
      (p.data.next_6_hours && p.data.next_6_hours.summary && p.data.next_6_hours.summary.symbol_code) || '';

    const p0 = ts[0];
    const det = (p0.data.instant && p0.data.instant.details) || {};
    const info0 = metInfo(symAt(p0), /night|polartwilight/.test(symAt(p0)));
    const wall0 = metWall(p0.time, off);

    // 未来 24 个时间步（近期约逐小时），同时统计区间高低温
    let hi24 = -Infinity, lo24 = Infinity;
    const hourly = [];
    for (let k = 0; k < ts.length && hourly.length < 24; k += 1) {
      const p = ts[k];
      const d = (p.data.instant && p.data.instant.details) || {};
      if (typeof d.air_temperature === 'number') {
        hi24 = Math.max(hi24, d.air_temperature);
        lo24 = Math.min(lo24, d.air_temperature);
      }
      const wl = metWall(p.time, off);
      const hi = metInfo(symAt(p), wl.hh >= 19 || wl.hh < 6);
      hourly.push({
        label: hourly.length === 0 ? '现在' : wl.hh + '时',
        temp: Math.round(d.air_temperature),
        pop: null,
        icon: hi.i,
      });
    }
    if (!Number.isFinite(hi24)) { hi24 = det.air_temperature; lo24 = det.air_temperature; }

    // 按当地日期归并出多日高低与代表天气
    const dayMap = new Map();
    ts.forEach((p) => {
      const wl = metWall(p.time, off);
      if (!wl.date) return;
      const d = (p.data.instant && p.data.instant.details) || {};
      if (!dayMap.has(wl.date)) dayMap.set(wl.date, { max: -Infinity, min: Infinity, sym: {} });
      const g = dayMap.get(wl.date);
      if (typeof d.air_temperature === 'number') {
        g.max = Math.max(g.max, d.air_temperature);
        g.min = Math.min(g.min, d.air_temperature);
      }
      const sc = symAt(p);
      if (sc) g.sym[sc] = (g.sym[sc] || 0) + 1;
    });
    const daily = [...dayMap.keys()].sort().slice(0, 7).map((date, i) => {
      const g = dayMap.get(date);
      let topSym = '', topN = -1;
      Object.keys(g.sym).forEach((s) => { if (g.sym[s] > topN) { topN = g.sym[s]; topSym = s; } });
      const di = metInfo(topSym, false);
      return {
        date, label: dayLabel(date, i), text: di.t, icon: di.i,
        max: Math.round(g.max), min: Math.round(g.min), pop: null,
      };
    });

    const today = {
      max: Math.round(hi24),
      min: Math.round(lo24),
      pop: null, uv: null,
      wind: Math.round(det.wind_speed || 0),
      code: info0.wmo,
      sunrise: null, sunset: null,
    };

    return {
      source: 'met',
      dateLabel: wall0.date ? fullDateLabel(wall0.date + 'T12:00') : '',
      current: {
        temp: Math.round(det.air_temperature),
        feels: null, // MET 不提供体感温度，UI 自动隐藏
        hum: Math.round(det.relative_humidity),
        wind: today.wind,
        pressure: det.air_pressure_at_sea_level ? Math.round(det.air_pressure_at_sea_level) : null,
        text: info0.t,
        icon: info0.i,
      },
      today,
      hourly,
      daily,
      advice: buildAdvice(today),
    };
  }

  const SOURCE_NAME = { om: 'Open-Meteo', met: 'MET Norway', wttr: 'wttr.in' };

  async function loadWeather(city, force) {
    const key = `${city.lat},${city.lon}`;
    const hit = cache.get(key);
    if (!force && hit && Date.now() - hit.ts < CACHE_TTL) return hit.data;

    // 空气质量独立请求，失败静默；三个预报源并行，各自失败返回 null
    const airP = fetchAirQuality(city).catch(() => null);
    const omP = fetchOpenMeteo(city).then((d) => ({ id: 'om', d })).catch(() => null);
    const metP = fetchMet(city).then((d) => ({ id: 'met', d })).catch(() => null);
    const wttrP = fetchWttr(city).then((d) => ({ id: 'wttr', d })).catch(() => null);

    // 主源按「字段完整度」优先级：Open-Meteo → MET Norway → wttr.in
    let main = await omP;
    if (!main) main = (await metP) || (await wttrP);
    if (!main) throw new Error('多个免费天气源都暂时连不上，请检查网络后重试');

    // 其余源最多再等 2.6 秒用于温度交叉核对，不让慢源卡住首屏
    await Promise.race([
      Promise.allSettled([metP, wttrP]),
      new Promise((r) => setTimeout(r, 2600)),
    ]);
    const settled = [await omP, await metP, await wttrP].filter(Boolean);
    const air = await airP;

    const data = main.d;
    data.air = air;
    data.sources = settled.map((x) => ({
      id: x.id,
      name: SOURCE_NAME[x.id] || x.id,
      temp: x.d.current && Number.isFinite(x.d.current.temp) ? x.d.current.temp : null,
      primary: x.id === main.id,
    }));

    // 多源温度汇总：只做核对结论，不混合数值，避免和逐小时/7 日数据自相矛盾
    const temps = data.sources.map((s) => s.temp).filter((n) => n != null);
    if (temps.length >= 2) {
      const spread = Math.max.apply(null, temps) - Math.min.apply(null, temps);
      const level = spread <= 2 ? 'same' : spread <= 4 ? 'minor' : 'diff';
      data.compare = {
        items: data.sources.filter((s) => s.temp != null),
        spread,
        level,
        text: level === 'same' ? '各源基本一致'
          : level === 'minor' ? '不同源略有差异'
          : '差异较明显，以主数据源为准',
      };
    }

    if (air && air.aqi > 100) {
      data.advice = String(data.advice || '').replace(/。$/, '') +
        '；空气质量' + air.level.t + '，敏感人群外出建议戴口罩。';
    }
    cache.set(key, { ts: Date.now(), data });
    return data;
  }

  /* ---------------- 样式（注入一次） ---------------- */
  function ensureStyle() {
    if (document.getElementById('wx-style')) return;
    const st = document.createElement('style');
    st.id = 'wx-style';
    st.textContent = `
.wx-wrap{display:flex;flex-direction:column;gap:14px;max-width:880px;padding-bottom:24px}
.wx-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap}
.wx-title{font-size:18px;font-weight:700;color:var(--text,#eef2f8)}
.wx-sub{font-size:12px;color:var(--text-dim,#9aa4b2);margin-top:3px}
.wx-search{position:relative;width:240px}
.wx-search input{width:100%;height:34px;box-sizing:border-box;padding:0 12px;border-radius:10px;font-size:12.5px;
  color:var(--text,#eef2f8);background:rgba(255,255,255,.05);border:1px solid var(--border,rgba(255,255,255,.14));outline:none}
.wx-search input:focus{border-color:rgba(125,180,255,.6);box-shadow:0 0 0 3px rgba(96,165,250,.16)}
.wx-suggest{position:absolute;top:39px;left:0;right:0;z-index:30;overflow:hidden;border-radius:12px;
  background:rgba(24,28,42,.92);border:1px solid rgba(255,255,255,.14);
  box-shadow:0 22px 50px -20px rgba(0,0,0,.8);backdrop-filter:blur(22px) saturate(170%)}
.wx-sug{padding:9px 12px;font-size:12.5px;cursor:pointer;color:var(--text,#eef2f8)}
.wx-sug small{color:var(--text-dim,#9aa4b2);margin-left:6px}
.wx-sug:hover,.wx-sug.on{background:rgba(120,160,255,.18)}
.wx-card{position:relative;border-radius:22px;padding:20px 22px;color:var(--text,#eef2f8);
  background:linear-gradient(158deg,rgba(66,74,96,var(--lkg-a,var(--panel-a,.3))) 0%,rgba(26,30,44,var(--lkg-a,var(--panel-a,.3))) 100%);
  border:1px solid var(--lkg-edge,rgba(255,255,255,.14));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.18),0 26px 60px -30px rgba(0,0,0,.7);
  backdrop-filter:blur(var(--glass-blur,6px)) saturate(var(--glass-sat,130%));
  -webkit-backdrop-filter:blur(var(--glass-blur,6px)) saturate(var(--glass-sat,130%))}
.wx-hero{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap;overflow:hidden}
.wx-city{font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px}
.wx-date{font-size:11.5px;color:var(--text-dim,#aab4c6);margin-top:2px}
.wx-main{display:flex;align-items:center;gap:16px;margin-top:10px}
.wx-temp{font-size:62px;line-height:1;font-weight:200;letter-spacing:-2px}
.wx-temp sup{font-size:24px;font-weight:300;vertical-align:top;margin-left:2px}
.wx-cond{display:flex;flex-direction:column;gap:4px}
.wx-cond b{font-size:15px;font-weight:600}
.wx-hilo{font-size:12.5px;color:var(--text-dim,#b6c0d2)}
.wx-bigicon{font-size:76px;line-height:1;filter:drop-shadow(0 10px 26px rgba(0,0,0,.4))}
.wx-advice{margin-top:16px;padding:10px 13px;border-radius:12px;font-size:12.5px;line-height:1.6;
  background:rgba(120,160,255,.12);border:1px solid rgba(140,175,255,.28);color:#dbe7ff}
.wx-cross{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-top:10px;padding:9px 13px;border-radius:13px;
  background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.09);
  font-size:11.5px;color:var(--text-dim,#9aa4b2)}
.wx-cross-tag{padding:2px 9px;border-radius:999px;font-weight:600;color:#cfe0ff;
  background:rgba(120,160,255,.18);border:1px solid rgba(140,175,255,.3)}
.wx-cross-i{white-space:nowrap}
.wx-cross-i b{color:var(--text,#eef2f8);font-weight:600;margin-left:3px}
.wx-cross-n{margin-left:auto;font-weight:600;white-space:nowrap}
.wx-cross-n.same{color:#6ee7a8}
.wx-cross-n.minor{color:#fbbf24}
.wx-cross-n.diff{color:#fb923c}
.wx-metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:14px}
.wx-metric{padding:11px 13px;border-radius:14px;background:rgba(255,255,255,.05);
  border:1px solid rgba(255,255,255,.09)}
.wx-metric span{display:block;font-size:11px;color:var(--text-dim,#9aa4b2);margin-bottom:5px}
.wx-metric b{font-size:15px;font-weight:600}
.wx-metric em{display:block;font-style:normal;font-size:10.5px;color:var(--text-dim,#9aa4b2);margin-top:3px}
.wx-metrics-extra{margin-top:8px}
.wx-seg{position:relative;display:grid;grid-template-columns:repeat(3,1fr);width:fit-content;min-width:282px;
  padding:3px;border-radius:13px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.1)}
.wx-thumb{position:absolute;top:3px;bottom:3px;left:0;width:0;border-radius:10px;pointer-events:none;
  background:linear-gradient(180deg,rgba(255,255,255,.26),rgba(255,255,255,.13));
  border:1px solid rgba(255,255,255,.3);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.42),0 8px 18px -10px rgba(0,0,0,.6);
  backdrop-filter:blur(12px) saturate(190%);-webkit-backdrop-filter:blur(12px) saturate(190%)}
.wx-seg.ready .wx-thumb{transition:transform .38s cubic-bezier(.25,.8,.25,1),width .38s cubic-bezier(.25,.8,.25,1)}
.wx-seg button{position:relative;z-index:1;height:30px;padding:0 18px;border:0;background:transparent;cursor:pointer;
  border-radius:10px;font-size:12.5px;color:var(--text-dim,#aab4c6);white-space:nowrap}
.wx-seg button.on{color:#fff;font-weight:600}
.wx-hours{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 8px}
.wx-hours::-webkit-scrollbar{height:7px}
.wx-hours::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:8px}
.wx-hour{flex:0 0 auto;width:66px;padding:11px 6px;text-align:center;border-radius:15px;
  background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.09)}
.wx-hour .h-t{font-size:11px;color:var(--text-dim,#9aa4b2)}
.wx-hour .h-i{font-size:22px;margin:7px 0}
.wx-hour .h-v{font-size:13.5px;font-weight:600}
.wx-hour .h-p{font-size:10.5px;color:#8fc4ff;margin-top:3px;min-height:13px}
.wx-day{display:grid;grid-template-columns:58px 30px 1fr 64px 120px;align-items:center;gap:10px;
  padding:10px 4px;border-top:1px solid rgba(255,255,255,.07)}
.wx-day:first-child{border-top:0}
.wx-day .d-l{font-size:12.5px;font-weight:600}
.wx-day .d-i{font-size:20px;text-align:center}
.wx-day .d-x{font-size:12px;color:var(--text-dim,#aab4c6);display:flex;gap:8px;align-items:center}
.wx-day .d-p{color:#8fc4ff;font-size:11px}
.wx-day .d-r{font-size:12px;text-align:right;color:var(--text-dim,#c2cad8)}
.wx-track{position:relative;height:5px;border-radius:6px;background:rgba(255,255,255,.1);overflow:hidden}
.wx-fill{position:absolute;top:0;bottom:0;border-radius:6px;background:linear-gradient(90deg,#60a5fa,#a78bfa,#fbbf24)}
.wx-state{padding:34px 18px;text-align:center;font-size:13px;color:var(--text-dim,#aab4c6)}
.wx-btn{height:32px;padding:0 14px;border-radius:10px;font-size:12.5px;cursor:pointer;color:var(--text,#eef2f8);
  background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.16)}
.wx-btn.primary{background:rgba(120,160,255,.22);border-color:rgba(120,160,255,.55)}
.wx-foot{font-size:11px;color:var(--text-dim,#7e8898);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.wx-link{background:none;border:0;color:#9dc3ff;font-size:11.5px;cursor:pointer;padding:0}
body[data-mode="light"] .wx-card{background:linear-gradient(158deg,rgba(255,255,255,.72),rgba(238,243,252,.62));
  border-color:rgba(20,30,55,.1);box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 26px 60px -34px rgba(30,40,70,.4)}
body[data-mode="light"] .wx-metric,body[data-mode="light"] .wx-hour{background:rgba(255,255,255,.55);border-color:rgba(20,30,55,.08)}
body[data-mode="light"] .wx-seg{background:rgba(20,30,55,.06);border-color:rgba(20,30,55,.08)}
body[data-mode="light"] .wx-seg button{color:#5c6678}
body[data-mode="light"] .wx-seg button.on{color:#16203a}
body[data-mode="light"] .wx-thumb{background:linear-gradient(180deg,#fff,#e9eef8);border-color:rgba(20,30,55,.1);
  box-shadow:0 6px 16px -10px rgba(30,40,70,.4)}
body[data-mode="light"] .wx-day{border-top-color:rgba(20,30,55,.08)}
body[data-mode="light"] .wx-cross{background:rgba(255,255,255,.55);border-color:rgba(20,30,55,.08)}
body[data-mode="light"] .wx-cross-i b{color:#16203a}
body[data-mode="light"] .wx-track{background:rgba(20,30,55,.1)}
body[data-mode="light"] .wx-suggest{background:rgba(255,255,255,.96);border-color:rgba(20,30,55,.1)}
@media (max-width:680px){
  .wx-metrics{grid-template-columns:repeat(2,1fr)}
  .wx-day{grid-template-columns:48px 28px 1fr 56px;}
  .wx-day .wx-track{display:none}
}
`;
    document.head.appendChild(st);
  }

  /* ---------------- 渲染 ---------------- */
  function render(host) {
    ensureStyle();
    let city = loadCity();
    let data = null;
    let dead = false;

    host.innerHTML = `
      <div class="wx-wrap">
        <div class="wx-head">
          <div>
            <div class="wx-title">天气</div>
            <div class="wx-sub">免费多源汇总 · 今日、逐小时与未来预报</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <div class="wx-search">
              <input id="wx-q" type="text" placeholder="搜索城市，如：阜阳 / 合肥" autocomplete="off">
              <div class="wx-suggest" id="wx-sug" hidden></div>
            </div>
            <button class="wx-btn" id="wx-refresh" title="刷新">刷新</button>
          </div>
        </div>
        <div id="wx-body"><div class="wx-state">正在获取天气…</div></div>
        <div class="wx-foot">
          <span id="wx-src"></span>
          <button class="wx-link" id="wx-default" hidden>回到默认城市 · 阜阳</button>
        </div>
      </div>`;

    const body = host.querySelector('#wx-body');
    const q = host.querySelector('#wx-q');
    const sug = host.querySelector('#wx-sug');
    const refreshBtn = host.querySelector('#wx-refresh');
    const defaultBtn = host.querySelector('#wx-default');
    const srcEl = host.querySelector('#wx-src');

    defaultBtn.hidden = city.name === DEFAULT_CITY.name && Math.abs(city.lat - DEFAULT_CITY.lat) < 0.01;

    function setCity(c) {
      city = c;
      saveCity(c);
      defaultBtn.hidden = c.name === DEFAULT_CITY.name;
      load(true);
    }

    defaultBtn.onclick = () => setCity(Object.assign({}, DEFAULT_CITY));
    refreshBtn.onclick = () => load(true);

    /* 城市搜索 */
    let searchTimer = null;
    let candidates = [];
    async function doSearch(kw) {
      if (!kw.trim()) { sug.hidden = true; sug.innerHTML = ''; return; }
      try {
        candidates = await searchCity(kw.trim());
        if (dead || q.value.trim() !== kw.trim()) return;
        if (!candidates.length) {
          sug.innerHTML = '<div class="wx-sug">没有匹配的城市</div>';
        } else {
          sug.innerHTML = candidates.map((c, i) =>
            `<div class="wx-sug" data-i="${i}">${esc(c.name)}<small>${esc([c.admin1, c.country].filter(Boolean).join(' '))}</small></div>`
          ).join('');
        }
        sug.hidden = false;
      } catch {
        sug.innerHTML = '<div class="wx-sug">搜索失败，可直接回车用当前定位</div>';
        sug.hidden = false;
      }
    }
    q.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const v = q.value;
      searchTimer = setTimeout(() => doSearch(v), 320);
    });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const first = sug.querySelector('.wx-sug[data-i]');
        if (first) first.dispatchEvent(new MouseEvent('mousedown'));
        sug.hidden = true;
      } else if (e.key === 'Escape') {
        sug.hidden = true;
      }
    });
    sug.addEventListener('mousedown', (e) => {
      const item = e.target.closest('.wx-sug[data-i]');
      if (!item) return;
      e.preventDefault();
      const c = candidates[+item.dataset.i];
      if (c) { q.value = ''; sug.hidden = true; setCity(c); }
    });
    q.addEventListener('blur', () => setTimeout(() => { sug.hidden = true; }, 160));

    function segHTML() {
      const hasHour = data.hourly && data.hourly.length;
      const hasDaily = data.daily && data.daily.length;
      if (!hasHour && !hasDaily) return '';
      const tabs = [['today', '今日']];
      if (hasHour) tabs.push(['hourly', '逐小时']);
      if (hasDaily) tabs.push(['daily', '7日']);
      if (tabs.length < 2) return '';
      return `<div class="wx-seg" id="wx-seg">
        <span class="wx-thumb"></span>
        ${tabs.map(([id, label], i) => `<button data-tab="${id}" class="${i === 0 ? 'on' : ''}">${label}</button>`).join('')}
      </div>`;
    }

    function heroHTML() {
      const c = data.current;
      const t = data.today;
      const air = data.air;
      // 第二排只在真有数据时才出现（没有空气质量或日出日落就不留空壳）
      const extra = [];
      if (air) {
        extra.push(`<div class="wx-metric"><span>空气质量</span>
          <b style="color:${air.level.c}">${air.aqi} ${esc(air.level.t)}</b>
          ${air.pm25 != null ? `<em>PM2.5 ${air.pm25}${air.pm10 != null ? ' · PM10 ' + air.pm10 : ''}</em>` : ''}</div>`);
      }
      if (t.sunrise) extra.push(`<div class="wx-metric"><span>日出</span><b>${t.sunrise}</b></div>`);
      if (t.sunset) extra.push(`<div class="wx-metric"><span>日落</span><b>${t.sunset}</b></div>`);
      if (t.uv != null) extra.push(`<div class="wx-metric"><span>紫外线指数</span><b>${t.uv}</b></div>`);

      return `
      <div class="wx-card wx-hero">
        <div>
          <div class="wx-city">${esc(city.name)}${city.admin1 ? `<span style="font-size:11px;color:var(--text-dim,#9aa4b2)">${esc(city.admin1)}</span>` : ''}</div>
          <div class="wx-date">${esc(data.dateLabel || '')}</div>
          <div class="wx-main">
            <div class="wx-temp">${c.temp}<sup>°</sup></div>
            <div class="wx-cond">
              <b>${esc(c.text)} ${c.icon}</b>
              <div class="wx-hilo">最高 ${t.max}° / 最低 ${t.min}°${c.feels != null ? ` · 体感 ${c.feels}°` : ''}</div>
            </div>
          </div>
        </div>
        <div class="wx-bigicon">${c.icon}</div>
      </div>
      <div class="wx-advice">${esc(data.advice)}</div>
      ${data.compare ? `<div class="wx-cross">
        <span class="wx-cross-tag">多源核对</span>
        ${data.compare.items.map((s) => `<span class="wx-cross-i">${esc(s.name)}<b>${s.temp}°</b></span>`).join('')}
        <span class="wx-cross-n ${data.compare.level}">${esc(data.compare.text)}</span>
      </div>` : ''}
      <div class="wx-metrics">
        <div class="wx-metric"><span>相对湿度</span><b>${c.hum}%</b></div>
        <div class="wx-metric"><span>风速</span><b>${c.wind} km/h</b></div>
        <div class="wx-metric"><span>降水概率</span><b>${t.pop == null ? '—' : t.pop + '%'}</b></div>
        <div class="wx-metric"><span>${c.pressure ? '气压' : '紫外线'}</span><b>${c.pressure ? c.pressure + ' hPa' : (t.uv != null ? t.uv : '—')}</b></div>
      </div>
      ${extra.length ? `<div class="wx-metrics wx-metrics-extra">${extra.join('')}</div>` : ''}`;
    }

    function hourlyHTML() {
      if (!data.hourly || !data.hourly.length) return '';
      return `<div class="wx-card"><div class="wx-hours">
        ${data.hourly.map((h) => `
          <div class="wx-hour">
            <div class="h-t">${esc(h.label)}</div>
            <div class="h-i">${h.icon}</div>
            <div class="h-v">${h.temp}°</div>
            <div class="h-p">${h.pop != null && h.pop >= 20 ? '💧' + h.pop + '%' : ''}</div>
          </div>`).join('')}
      </div></div>`;
    }

    function dailyHTML() {
      if (!data.daily || !data.daily.length) return '';
      const lows = data.daily.map((d) => d.min);
      const highs = data.daily.map((d) => d.max);
      const lo = Math.min.apply(null, lows);
      const hi = Math.max.apply(null, highs);
      const span = Math.max(1, hi - lo);
      return `<div class="wx-card">
        ${data.daily.map((d) => {
          const left = ((d.min - lo) / span) * 100;
          const width = Math.max(8, ((d.max - d.min) / span) * 100);
          return `<div class="wx-day">
            <div class="d-l">${esc(d.label)}</div>
            <div class="d-i">${d.icon}</div>
            <div class="d-x"><span>${esc(d.text)}</span>${d.pop != null && d.pop >= 30 ? `<span class="d-p">💧${d.pop}%</span>` : ''}</div>
            <div class="d-r">${d.min}° / ${d.max}°</div>
            <div class="wx-track"><div class="wx-fill" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></div></div>
          </div>`;
        }).join('')}
      </div>`;
    }

    function paint() {
      if (!data) return;
      const srcCount = (data.sources || []).length;
      if (data.source === 'met') {
        srcEl.textContent = 'Open-Meteo 暂不可用，已切换 MET Norway（免费 · 无需 Key）' +
          (srcCount > 1 ? ` · 另有 ${srcCount - 1} 个源参与核对` : '');
      } else if (data.source === 'wttr') {
        srcEl.textContent = srcCount > 1
          ? '主预报源暂不可用，已切换 wttr.in 备用源（仅今日概况）· 多源温度仍可核对'
          : '当前为备用数据源 wttr.in（仅今日概况）· 主源暂时不可用';
      } else {
        srcEl.textContent = srcCount > 1
          ? `主数据 Open-Meteo · 已汇总 ${srcCount} 个免费数据源（温度交叉核对）`
          : '数据：Open-Meteo（免费、无需 Key）';
      }

      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:13px">
          ${segHTML()}
          <div class="wx-panel" data-panel="today">${heroHTML()}</div>
          <div class="wx-panel" data-panel="hourly" hidden>${hourlyHTML()}</div>
          <div class="wx-panel" data-panel="daily" hidden>${dailyHTML()}</div>
        </div>`;

      const seg = body.querySelector('#wx-seg');
      if (seg) {
        const thumb = seg.querySelector('.wx-thumb');
        const btns = Array.from(seg.querySelectorAll('button'));
        const move = (animate) => {
          const on = seg.querySelector('button.on') || btns[0];
          if (!on) return;
          if (!animate) thumb.style.transition = 'none';
          thumb.style.width = on.offsetWidth + 'px';
          thumb.style.transform = `translateX(${on.offsetLeft}px)`;
          if (!animate) { void thumb.offsetWidth; thumb.style.transition = ''; }
        };
        requestAnimationFrame(() => {
          move(false);
          requestAnimationFrame(() => seg.classList.add('ready'));
        });
        btns.forEach((b) => b.addEventListener('click', () => {
          if (b.classList.contains('on')) return;
          btns.forEach((x) => x.classList.remove('on'));
          b.classList.add('on');
          move(true);
          const tab = b.dataset.tab;
          body.querySelectorAll('.wx-panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
        }));
        const onResize = () => { if (!document.body.contains(seg)) { window.removeEventListener('resize', onResize); return; } move(false); };
        window.addEventListener('resize', onResize);
      }
    }

    async function load(force) {
      body.innerHTML = '<div class="wx-state">正在获取天气…</div>';
      srcEl.textContent = '';
      try {
        data = await loadWeather(city, force);
        if (dead) return;
        paint();
      } catch (e) {
        if (dead) return;
        body.innerHTML = `<div class="wx-card wx-state">${esc(e.message || '天气获取失败')}
          <div style="margin-top:14px"><button class="wx-btn primary" id="wx-retry">重试</button></div></div>`;
        const rb = body.querySelector('#wx-retry');
        if (rb) rb.onclick = () => load(true);
      }
    }

    load(false);
  }

  if (typeof window.registerFeatPage === 'function') {
    window.registerFeatPage(PAGE, render);
  }
})();
