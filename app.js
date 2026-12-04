/* =========================================================
   JejakKaki — Modular Vanilla JavaScript
   Bagian:
   1. Config & Storage Keys
   2. Audio Utilities (Downsample, WAV Encoder, Base64, Metrics)
   3. Waveform Visualizer (Canvas HiDPI 60 FPS)
   4. Demo Simulator (Web Audio Procedural Synthesizer)
   5. Gemini Multimodal API Service
   6. Local Fallback Heuristic (Jika belum memasukkan API Key)
   7. UI & App Controller
   ========================================================= */

(() => {
  "use strict";

  /* -------------------------------------------------------
     1. CONFIG & CONSTANTS
     ------------------------------------------------------- */
  const CONFIG = {
    RECORD_DURATION_MS: 5000,
    TARGET_SAMPLE_RATE: 16000,
    FFT_SIZE: 2048,
    MAX_HISTORY: 5,
    STORAGE_KEYS: {
      API_KEY: "jejakkaki_gemini_api_key",
      MODEL: "jejakkaki_gemini_model",
      THEME: "jejakkaki_theme",
      HISTORY: "jejakkaki_history"
    },
    DEFAULT_MODEL: "gemini-2.5-flash",
    CATEGORIES: {
      laptop: "Laptop / PC (Kipas, Harddisk, Pendingin)",
      motor: "Motor / Kendaraan (Mesin, Rantai Keteng, CVT)",
      elektronik: "Elektronik Rumah Tangga (AC, Kulkas, Mesin Cuci)",
      lainnya: "Peralatan Mesin Harian Lainnya"
    }
  };

  /* -------------------------------------------------------
     2. AUDIO UTILITIES (WAV ENCODER, METRICS, BASE64)
     ------------------------------------------------------- */
  const AudioUtils = {
    downsampleBuffer(float32Buffer, inputRate, outputRate) {
      if (outputRate >= inputRate) return float32Buffer;
      const ratio = inputRate / outputRate;
      const newLength = Math.round(float32Buffer.length / ratio);
      const result = new Float32Array(newLength);
      let offsetResult = 0;
      let offsetBuffer = 0;

      while (offsetResult < result.length) {
        const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
        let accum = 0;
        let count = 0;
        for (let i = offsetBuffer; i < nextOffsetBuffer && i < float32Buffer.length; i++) {
          accum += float32Buffer[i];
          count++;
        }
        result[offsetResult] = count > 0 ? accum / count : 0;
        offsetResult++;
        offsetBuffer = nextOffsetBuffer;
      }
      return result;
    },

    mergeFloat32Chunks(chunks) {
      const totalLength = chunks.reduce((sum, arr) => sum + arr.length, 0);
      const merged = new Float32Array(totalLength);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      return merged;
    },

    encodeWAV(samples, sampleRate) {
      const buffer = new ArrayBuffer(44 + samples.length * 2);
      const view = new DataView(buffer);

      const writeString = (offset, str) => {
        for (let i = 0; i < str.length; i++) {
          view.setUint8(offset + i, str.charCodeAt(i));
        }
      };

      writeString(0, "RIFF");
      view.setUint32(4, 36 + samples.length * 2, true);
      writeString(8, "WAVE");
      writeString(12, "fmt ");
      view.setUint32(16, 16, true);       // PCM chunk size
      view.setUint16(20, 1, true);        // PCM format
      view.setUint16(22, 1, true);        // Mono
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);        // Block align
      view.setUint16(34, 16, true);       // 16-bit
      writeString(36, "data");
      view.setUint32(40, samples.length * 2, true);

      let offset = 44;
      for (let i = 0; i < samples.length; i++, offset += 2) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }

      return new Blob([view], { type: "audio/wav" });
    },

    blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const result = String(reader.result || "");
          const commaIdx = result.indexOf(",");
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error("Gagal mengonversi file audio ke Base64."));
        reader.readAsDataURL(blob);
      });
    },

    analyzeFrame(timeData, freqData, sampleRate, fftSize) {
      // 1. RMS -> estimasi dB
      let sumSquares = 0;
      for (let i = 0; i < timeData.length; i++) {
        sumSquares += timeData[i] * timeData[i];
      }
      const rms = Math.sqrt(sumSquares / timeData.length);
      const dbfs = 20 * Math.log10(Math.max(rms, 1e-5));
      // Pemetaan relatif ke skala lingkungan yang mudah dibaca awam (~28 - 108 dB)
      const db = Math.round(Math.max(28, Math.min(108, dbfs + 98)));

      // 2. Frekuensi Dominan (35 Hz - 8000 Hz)
      const binWidth = sampleRate / fftSize;
      const minBin = Math.max(1, Math.floor(35 / binWidth));
      const maxBin = Math.min(freqData.length - 1, Math.ceil(8000 / binWidth));

      let peakVal = 0;
      let peakBin = 0;
      let lowSum = 0, lowCount = 0;
      let midSum = 0, midCount = 0;
      let highSum = 0, highCount = 0;

      for (let i = minBin; i <= maxBin; i++) {
        const val = freqData[i];
        const freq = i * binWidth;
        if (val > peakVal) {
          peakVal = val;
          peakBin = i;
        }
        if (freq < 250) { lowSum += val; lowCount++; }
        else if (freq < 1500) { midSum += val; midCount++; }
        else { highSum += val; highCount++; }
      }

      const dominantHz = peakVal > 22 ? Math.round(peakBin * binWidth) : 0;

      return {
        db,
        dominantHz,
        bands: {
          low: lowCount ? lowSum / lowCount : 0,
          mid: midCount ? midSum / midCount : 0,
          high: highCount ? highSum / highCount : 0
        }
      };
    },

    describeFrequency(hz) {
      if (!hz || hz < 30) return "Hening / suara sangat pelan";
      if (hz < 180) return "Nada rendah (dengung / getaran berat)";
      if (hz < 600) return "Nada menengah-rendah (putaran motor/kipas)";
      if (hz < 1800) return "Nada menengah (gesekan / ketukan mekanis)";
      return "Nada tinggi (decitan / siulan / bearing aus)";
    },

    summarizeTelemetry(samples) {
      if (!samples.length) {
        return {
          avgHz: 0,
          peakHz: 0,
          avgDb: 30,
          peakDb: 30,
          character: "Tidak ada sinyal signifikan"
        };
      }

      const validHz = samples.map((s) => s.dominantHz).filter((h) => h > 0);
      const dbs = samples.map((s) => s.db);

      const avgHz = validHz.length
        ? Math.round(validHz.reduce((a, b) => a + b, 0) / validHz.length)
        : 0;
      const peakHz = validHz.length ? Math.max(...validHz) : 0;
      const avgDb = Math.round(dbs.reduce((a, b) => a + b, 0) / dbs.length);
      const peakDb = Math.max(...dbs);

      const lowAvg = samples.reduce((a, s) => a + s.bands.low, 0) / samples.length;
      const midAvg = samples.reduce((a, s) => a + s.bands.mid, 0) / samples.length;
      const highAvg = samples.reduce((a, s) => a + s.bands.high, 0) / samples.length;

      let character = "Spektrum seimbang";
      if (highAvg >= lowAvg && highAvg >= midAvg && highAvg > 15) {
        character = "Dominan frekuensi tinggi (cenderung berdecit/nyaring)";
      } else if (lowAvg >= midAvg && lowAvg >= highAvg && lowAvg > 15) {
        character = "Dominan frekuensi rendah (cenderung berdengung/bergetar)";
      } else if (midAvg > 15) {
        character = "Dominan frekuensi menengah (putaran/ketukan mekanis)";
      }

      return { avgHz, peakHz, avgDb, peakDb, character };
    }
  };

  /* -------------------------------------------------------
     3. CANVAS WAVEFORM VISUALIZER (HiDPI)
     ------------------------------------------------------- */
  class WaveformVisualizer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.resize();
      window.addEventListener("resize", () => this.resize());
      this.drawIdle();
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.width = Math.max(200, rect.width);
      this.height = Math.max(120, rect.height);
      this.canvas.width = Math.floor(this.width * dpr);
      this.canvas.height = Math.floor(this.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    getThemeColors() {
      const style = getComputedStyle(document.documentElement);
      return {
        bg: style.getPropertyValue("--canvas-bg").trim() || "#0f172a",
        grid: style.getPropertyValue("--canvas-grid").trim() || "rgba(148,163,184,0.16)",
        wave: style.getPropertyValue("--wave-color").trim() || "#38bdf8",
        idle: style.getPropertyValue("--wave-idle").trim() || "#64748b"
      };
    }

    drawGrid(colors) {
      const { ctx, width, height } = this;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      // Garis tengah horizontal & kuartil
      [0.25, 0.5, 0.75].forEach((ratio) => {
        const y = Math.round(height * ratio) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      });
      // Garis vertikal
      const cols = 8;
      for (let i = 1; i < cols; i++) {
        const x = Math.round((width / cols) * i) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      ctx.stroke();
    }

    drawIdle() {
      const colors = this.getThemeColors();
      this.drawGrid(colors);
      const { ctx, width, height } = this;
      ctx.strokeStyle = colors.idle;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();
    }

    drawLive(timeData, freqData) {
      const colors = this.getThemeColors();
      this.drawGrid(colors);
      const { ctx, width, height } = this;

      // Spektrum bar halus di latar belakang
      if (freqData) {
        const barCount = 48;
        const step = Math.max(1, Math.floor((freqData.length * 0.45) / barCount));
        const barWidth = width / barCount;
        ctx.fillStyle = "rgba(56, 189, 248, 0.18)";
        for (let i = 0; i < barCount; i++) {
          const mag = freqData[i * step] / 255;
          const barH = mag * (height * 0.82);
          ctx.fillRect(i * barWidth + 1, height - barH, Math.max(2, barWidth - 3), barH);
        }
      }

      // Garis gelombang waveform utama
      ctx.strokeStyle = colors.wave;
      ctx.lineWidth = 2.4;
      ctx.lineJoin = "round";
      ctx.beginPath();

      const sliceWidth = width / timeData.length;
      let x = 0;
      for (let i = 0; i < timeData.length; i++) {
        const v = timeData[i];
        const y = height / 2 + v * (height * 0.42);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        x += sliceWidth;
      }
      ctx.stroke();
    }
  }

  /* -------------------------------------------------------
     4. MODE SIMULASI / DEMO (WEB AUDIO SYNTHESIZER)
     ------------------------------------------------------- */
  const DEMO_SCENARIOS = [
    {
      id: "laptop_fan",
      category: "laptop",
      label: "Kipas Laptop Berdecit & Bergetar",
      shortDesc: "Suara siulan nyaring + getaran kasar khas kipas penuh debu atau bearing mulai aus.",
      badgeColor: "Kuning",
      mockDiagnosis: {
        status_warna: "Kuning",
        judul_diagnosis: "Kipas Pendingin Laptop Kotor atau Bearing Mulai Aus",
        penjelasan_awam:
          "Terdeteksi suara decitan bernada tinggi disertai getaran kecil berulang. Biasanya ini terjadi karena baling-baling kipas laptop tersumbat gumpalan debu atau pelumas as kipas mulai mengering sehingga putarannya tidak lagi mulus.",
        pertolongan_pertama: [
          "Matikan laptop dan pastikan ventilasi udara bawah tidak tertutup bantal, kasur, atau taplak kain.",
          "Tiup debu di lubang ventilasi menggunakan blower angin atau semprotan udara khusus (hindari meniup langsung dengan mulut agar tidak lembap).",
          "Pantau suhu laptop; hindari menjalankan aplikasi berat berjam-jam sebelum kipas dibersihkan."
        ],
        estimasi_urgensi:
          "Disarankan untuk dibersihkan di tempat servis dalam 1–2 minggu ke depan agar prosesor tidak kepanasan (overheat)."
      }
    },
    {
      id: "motor_knock",
      category: "motor",
      label: "Mesin Motor Ngelitik & Kasar",
      shortDesc: "Ketukan logam berulang di atas suara mesin rendah, indikasi oli kurang atau rantai keteng longgar.",
      badgeColor: "Merah",
      mockDiagnosis: {
        status_warna: "Merah",
        judul_diagnosis: "Indikasi Ketukan Logam Keras pada Mesin Motor",
        penjelasan_awam:
          "Terdengar bunyi ketukan logam yang tajam dan berulang mengikuti irama mesin. Pada penggunaan harian, bunyi seperti ini sering muncul karena oli mesin sudah terlalu sedikit/encer, setelan katup longgar, atau rantai keteng mulai kendur.",
        pertolongan_pertama: [
          "Segera matikan mesin dan biarkan dingin sekitar 10 menit sebelum melakukan pengecekan.",
          "Periksa ketinggian dan warna oli lewat stik pengukur (dipstick); jika kering atau sangat hitam pekat, jangan dipaksa jalan jauh.",
          "Hindari menarik gas tinggi dan bawa motor perlahan atau gunakan layanan angkut bila suara ketukan semakin keras."
        ],
        estimasi_urgensi:
          "Segera bawa ke bengkel dalam 1–2 hari ini (atau hari ini juga jika oli ternyata kosong) untuk mencegah kerusakan piston."
      }
    },
    {
      id: "ac_hum",
      category: "elektronik",
      label: "Unit AC Berdengung Berat & Bergetar",
      shortDesc: "Dengung frekuensi rendah yang naik-turun kuat, khas dudukan baut longgar atau kompresor bekerja berat.",
      badgeColor: "Kuning",
      mockDiagnosis: {
        status_warna: "Kuning",
        judul_diagnosis: "Getaran Berlebih & Dengung Berat pada Unit AC",
        penjelasan_awam:
          "Suara dengung berat bernada rendah yang berdenyut menunjukkan unit sedang bekerja ekstra keras atau ada bagian rangka/baut dudukan yang ikut bergetar. Sering kali pemicunya adalah filter sangat kotor sehingga aliran udara terhambat.",
        pertolongan_pertama: [
          "Matikan AC lalu buka penutup depan unit dalam (indoor) untuk mencuci saringan debu (filter) dengan air bersih.",
          "Cek apakah penutup plastik AC atau pipa di dinding bergetar menyentuh tembok dan kencangkan jika ada bagian yang longgar.",
          "Nyalakan kembali AC pada suhu wajar (24–25°C) untuk melihat apakah dengung berkurang."
        ],
        estimasi_urgensi:
          "Jadwalkan cuci AC dan pengecekan teknisi dalam 1 minggu bila dengung tetap berat setelah filter dibersihkan."
      }
    },
    {
      id: "washer_normal",
      category: "elektronik",
      label: "Mesin Cuci Berputar Normal (Pembanding Sehat)",
      shortDesc: "Putaran halus dan stabil tanpa ketukan atau decitan tajam — contoh kondisi mesin sehat.",
      badgeColor: "Hijau",
      mockDiagnosis: {
        status_warna: "Hijau",
        judul_diagnosis: "Suara Putaran Mesin Terdengar Normal & Stabil",
        penjelasan_awam:
          "Ritme suara terdengar rata, halus, dan tidak ditemukan decitan tajam maupun benturan keras. Ini menandakan putaran tabung dan motor penggerak berada dalam kondisi seimbang.",
        pertolongan_pertama: [
          "Tetap jaga kapasitas cucian agar tidak melebihi batas maksimal tabung.",
          "Pastikan posisi keempat kaki mesin cuci rata di lantai agar getaran tetap minim.",
          "Bersihkan filter pembuangan air secara berkala sebulan sekali sebagai perawatan rutin."
        ],
        estimasi_urgensi:
          "Tidak perlu dibawa ke teknisi. Lakukan pemeriksaan ulang hanya jika suatu saat muncul suara benturan atau decitan baru."
      }
    }
  ];

  const DemoSimulator = {
    async createScenarioBuffer(scenarioId) {
      const sampleRate = CONFIG.TARGET_SAMPLE_RATE;
      const durationSec = CONFIG.RECORD_DURATION_MS / 1000;
      const length = sampleRate * durationSec;
      const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const offlineCtx = new OfflineCtx(1, length, sampleRate);

      // Helper white noise buffer
      const createNoiseBuffer = () => {
        const nb = offlineCtx.createBuffer(1, length, sampleRate);
        const data = nb.getChannelData(0);
        for (let i = 0; i < length; i++) {
          data[i] = Math.random() * 2 - 1;
        }
        return nb;
      };

      if (scenarioId === "laptop_fan") {
        // Suara aliran udara kipas
        const noise = offlineCtx.createBufferSource();
        noise.buffer = createNoiseBuffer();
        const bp = offlineCtx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 1100;
        bp.Q.value = 1.4;
        const nGain = offlineCtx.createGain();
        nGain.gain.value = 0.18;
        noise.connect(bp).connect(nGain).connect(offlineCtx.destination);
        noise.start(0);

        // Decitan bearing nada tinggi (~1850 Hz) dengan modulasi
        const whine = offlineCtx.createOscillator();
        whine.type = "sawtooth";
        whine.frequency.value = 1820;

        const lfo = offlineCtx.createOscillator();
        lfo.frequency.value = 7.5;
        const lfoGain = offlineCtx.createGain();
        lfoGain.gain.value = 45;
        lfo.connect(lfoGain).connect(whine.frequency);

        const wFilter = offlineCtx.createBiquadFilter();
        wFilter.type = "bandpass";
        wFilter.frequency.value = 1850;
        wFilter.Q.value = 5;

        const wGain = offlineCtx.createGain();
        wGain.gain.value = 0.24;
        whine.connect(wFilter).connect(wGain).connect(offlineCtx.destination);
        whine.start(0);
        lfo.start(0);

        // Getaran rattling kecil
        for (let t = 0.08; t < durationSec; t += 0.14) {
          const osc = offlineCtx.createOscillator();
          osc.type = "triangle";
          osc.frequency.value = 320 + (t % 0.3) * 180;
          const g = offlineCtx.createGain();
          g.gain.setValueAtTime(0.001, t);
          g.gain.exponentialRampToValueAtTime(0.22, t + 0.01);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
          osc.connect(g).connect(offlineCtx.destination);
          osc.start(t);
          osc.stop(t + 0.06);
        }
      } else if (scenarioId === "motor_knock") {
        // Suara idle mesin motor (~92 Hz)
        const engine = offlineCtx.createOscillator();
        engine.type = "sawtooth";
        engine.frequency.value = 92;
        const lp = offlineCtx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 420;
        const eGain = offlineCtx.createGain();
        eGain.gain.value = 0.34;
        engine.connect(lp).connect(eGain).connect(offlineCtx.destination);
        engine.start(0);

        // Ketukan logam tajam berulang (ngelitik)
        for (let t = 0.05; t < durationSec; t += 0.095) {
          const knock = offlineCtx.createOscillator();
          knock.type = "square";
          knock.frequency.setValueAtTime(2350, t);
          knock.frequency.exponentialRampToValueAtTime(780, t + 0.025);
          const kGain = offlineCtx.createGain();
          kGain.gain.setValueAtTime(0.001, t);
          kGain.gain.exponentialRampToValueAtTime(0.38, t + 0.004);
          kGain.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
          knock.connect(kGain).connect(offlineCtx.destination);
          knock.start(t);
          knock.stop(t + 0.032);
        }
      } else if (scenarioId === "ac_hum") {
        // Dengung kompresor 100 Hz + harmonik 200 Hz berdenyut
        const hum1 = offlineCtx.createOscillator();
        hum1.type = "sine";
        hum1.frequency.value = 100;

        const hum2 = offlineCtx.createOscillator();
        hum2.type = "sawtooth";
        hum2.frequency.value = 200;

        const lp = offlineCtx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 360;

        const master = offlineCtx.createGain();
        master.gain.value = 0.32;

        // Modulasi denyut berat (2.4 Hz)
        const ampLfo = offlineCtx.createOscillator();
        ampLfo.frequency.value = 2.4;
        const ampDepth = offlineCtx.createGain();
        ampDepth.gain.value = 0.14;
        ampLfo.connect(ampDepth).connect(master.gain);

        hum1.connect(master);
        hum2.connect(lp).connect(master);
        master.connect(offlineCtx.destination);

        hum1.start(0);
        hum2.start(0);
        ampLfo.start(0);
      } else {
        // Pembanding sehat: putaran halus & stabil
        const motor = offlineCtx.createOscillator();
        motor.type = "sine";
        motor.frequency.value = 125;
        const mGain = offlineCtx.createGain();
        mGain.gain.value = 0.08;
        motor.connect(mGain).connect(offlineCtx.destination);
        motor.start(0);

        const noise = offlineCtx.createBufferSource();
        noise.buffer = createNoiseBuffer();
        const lp = offlineCtx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 450;
        const nGain = offlineCtx.createGain();
        nGain.gain.value = 0.05;
        noise.connect(lp).connect(nGain).connect(offlineCtx.destination);
        noise.start(0);
      }

      return offlineCtx.startRendering();
    }
  };

  /* -------------------------------------------------------
     5. GEMINI MULTIMODAL API SERVICE
     ------------------------------------------------------- */
  const GeminiService = {
    getApiKey() {
      return (localStorage.getItem(CONFIG.STORAGE_KEYS.API_KEY) || "").trim();
    },

    setApiKey(key) {
      const cleaned = (key || "").trim();
      if (cleaned) localStorage.setItem(CONFIG.STORAGE_KEYS.API_KEY, cleaned);
      else localStorage.removeItem(CONFIG.STORAGE_KEYS.API_KEY);
    },

    getModel() {
      return localStorage.getItem(CONFIG.STORAGE_KEYS.MODEL) || CONFIG.DEFAULT_MODEL;
    },

    setModel(model) {
      localStorage.setItem(CONFIG.STORAGE_KEYS.MODEL, model || CONFIG.DEFAULT_MODEL);
    },

    async analyzeAudio({ wavBase64, categoryKey, telemetry }) {
      const apiKey = this.getApiKey();
      if (!apiKey) {
        throw new Error("API Key Gemini belum diatur.");
      }

      const model = this.getModel();
      const categoryLabel = CONFIG.CATEGORIES[categoryKey] || CONFIG.CATEGORIES.lainnya;

      const promptText = `
Kamu adalah "JejakKaki", asisten ahli akustik mesin harian yang menjelaskan hasil deteksi dini kerusakan kepada ORANG AWAM dalam Bahasa Indonesia yang ramah, jelas, dan mudah dipahami (hindari istilah bengkel yang terlalu teknis).

Analisis rekaman audio berdurasi 5 detik terlampir bersama data pengukuran sensor mikrofon berikut:
- Kategori Perangkat: ${categoryLabel}
- Rata-rata Frekuensi Dominan: ${telemetry.avgHz} Hz (Puncak: ${telemetry.peakHz} Hz)
- Rata-rata Tingkat Kebisingan: ${telemetry.avgDb} dB (Puncak: ${telemetry.peakDb} dB)
- Karakter Spektrum: ${telemetry.character}

Instruksi penilaian:
1. Dengarkan pola suara (dengung, decitan, ketukan, getaran tak beraturan, atau halus normal).
2. Jika audio sangat sunyi atau hanya suara ruangan/bicara manusia tanpa suara mesin jelas, nyatakan dengan jujur dan beri saran cara merekam lebih dekat ke mesin.
3. Berikan output JSON terstruktur yang ketat:
   - status_warna: pilih tepat salah satu dari "Hijau" (normal/aman), "Kuning" (perlu perhatian/perawatan ringan), atau "Merah" (indikasi kerusakan serius/segera periksa).
   - judul_diagnosis: singkat, jelas, maksimal 10 kata.
   - penjelasan_awam: 2–3 kalimat bahasa sehari-hari menjelaskan bunyi apa yang terdeteksi dan kemungkinan penyebabnya.
   - pertolongan_pertama: array berisi TEPAT 3 langkah praktis dan aman yang bisa dilakukan sendiri oleh pengguna di rumah.
   - estimasi_urgensi: 1 kalimat tegas mengenai kapan sebaiknya dibawa ke teknisi/bengkel.
      `.trim();

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const payload = {
        contents: [
          {
            role: "user",
            parts: [
              { text: promptText },
              {
                inline_data: {
                  mime_type: "audio/wav",
                  data: wavBase64
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              status_warna: {
                type: "STRING",
                enum: ["Hijau", "Kuning", "Merah"]
              },
              judul_diagnosis: { type: "STRING" },
              penjelasan_awam: { type: "STRING" },
              pertolongan_pertama: {
                type: "ARRAY",
                items: { type: "STRING" }
              },
              estimasi_urgensi: { type: "STRING" }
            },
            required: [
              "status_warna",
              "judul_diagnosis",
              "penjelasan_awam",
              "pertolongan_pertama",
              "estimasi_urgensi"
            ]
          }
        }
      };

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const msg = data?.error?.message || `HTTP ${response.status}`;
        if (response.status === 400 || response.status === 401 || response.status === 403) {
          throw new Error(`API Key tidak valid atau akses ditolak (${msg}). Periksa kembali di Pengaturan AI.`);
        }
        if (response.status === 429) {
          throw new Error("Kuota permintaan Gemini API sedang penuh. Coba lagi beberapa saat lagi.");
        }
        throw new Error(`Gagal menghubungi Gemini API: ${msg}`);
      }

      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        throw new Error("Gemini tidak mengembalikan teks diagnosis. Coba rekam ulang di lingkungan lebih jelas.");
      }

      const cleanedJson = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleanedJson);
      return this.normalizeDiagnosis(parsed);
    },

    normalizeDiagnosis(obj) {
      const allowedColors = ["Hijau", "Kuning", "Merah"];
      const color = allowedColors.includes(obj.status_warna) ? obj.status_warna : "Kuning";
      const steps = Array.isArray(obj.pertolongan_pertama)
        ? obj.pertolongan_pertama.filter(Boolean).slice(0, 3)
        : [];
      while (steps.length < 3) {
        steps.push("Amati apakah suara berubah saat perangkat digunakan beberapa menit ke depan.");
      }

      return {
        status_warna: color,
        judul_diagnosis: String(obj.judul_diagnosis || "Hasil Pemeriksaan Suara Mesin"),
        penjelasan_awam: String(
          obj.penjelasan_awam || "Analisis selesai. Silakan cek suara mesin Anda secara berkala."
        ),
        pertolongan_pertama: steps,
        estimasi_urgensi: String(
          obj.estimasi_urgensi || "Bawa ke teknisi jika bunyi semakin keras atau disertai bau/panas berlebih."
        )
      };
    }
  };

  /* -------------------------------------------------------
     6. ANALISIS DASAR LOKAL (FALLBACK TANPA API KEY)
     ------------------------------------------------------- */
  function createLocalFallbackDiagnosis(categoryKey, telemetry) {
    const catName = CONFIG.CATEGORIES[categoryKey] || "perangkat Anda";

    if (telemetry.peakDb < 46) {
      return {
        status_warna: "Hijau",
        judul_diagnosis: "Suara Terukur Sangat Pelan / Halus",
        penjelasan_awam: `Rekaman pada ${catName} menunjukkan tingkat kebisingan rendah (puncak ${telemetry.peakDb} dB). Kemungkinan mesin berjalan halus, atau posisi mikrofon masih terlalu jauh dari sumber bunyi.`,
        pertolongan_pertama: [
          "Coba rekam ulang dengan mendekatkan mikrofon 10–15 cm ke bagian mesin yang bersuara.",
          "Masukkan Gemini API Key di Pengaturan AI agar suara asli bisa dianalisis lebih akurat oleh AI.",
          "Lakukan pemantauan rutin jika suatu saat muncul bunyi baru."
        ],
        estimasi_urgensi: "Belum perlu ke teknisi. Pastikan saja pengukuran dilakukan cukup dekat dengan mesin."
      };
    }

    if (telemetry.peakDb >= 82) {
      return {
        status_warna: "Merah",
        judul_diagnosis: "Kebisingan Tinggi Terdeteksi pada Mesin",
        penjelasan_awam: `Sensor mikrofon menangkap suara cukup keras (puncak ${telemetry.peakDb} dB, frekuensi dominan sekitar ${telemetry.avgHz} Hz). Kebisingan setinggi ini patut diwaspadai sebagai tanda gesekan berat, komponen longgar, atau kurang pelumas.`,
        pertolongan_pertama: [
          "Matikan perangkat sementara dan periksa apakah ada bagian luar yang bergetar atau terasa sangat panas.",
          "Masukkan Gemini API Key di Pengaturan AI lalu klik tombol Analisis AI di bawah untuk diagnosis mendalam.",
          "Hindari memaksa perangkat bekerja terus-menerus sebelum sumber suara dipastikan aman."
        ],
        estimasi_urgensi: "Sebaiknya segera diperiksa teknisi dalam 1–2 hari bila bunyi terasa lebih keras dari biasanya."
      };
    }

    return {
      status_warna: "Kuning",
      judul_diagnosis: "Terdeteksi Getaran / Suara Menengah",
      penjelasan_awam: `Rekaman menangkap suara stabil pada kisaran ${telemetry.avgDb} dB dengan karakter ${telemetry.character.toLowerCase()}. Untuk membedakan apakah ini suara wajar atau gejala awal kerusakan, disarankan memakai analisis multimodal Gemini AI.`,
      pertolongan_pertama: [
        "Periksa kebersihan ventilasi, filter, atau bagian luar mesin dari debu dan benda yang mengganjal.",
        "Pastikan posisi perangkat berdiri rata dan tidak menyentuh benda keras yang memicu getaran.",
        "Tambahkan Gemini API Key di menu Pengaturan AI untuk menerjemahkan detail suara ini."
      ],
      estimasi_urgensi: "Pantau selama beberapa hari; bawa ke teknisi jika bunyi makin nyaring atau disertai penurunan kinerja."
    };
  }

  /* -------------------------------------------------------
     7. UI & APP CONTROLLER
     ------------------------------------------------------- */
  const els = {
    themeToggleBtn: document.getElementById("themeToggleBtn"),
    themeIcon: document.getElementById("themeIcon"),
    apiStatusBadge: document.getElementById("apiStatusBadge"),
    openSettingsBtn: document.getElementById("openSettingsBtn"),

    categoryBtns: Array.from(document.querySelectorAll(".category-btn")),
    waveformCanvas: document.getElementById("waveformCanvas"),
    statusPill: document.getElementById("statusPill"),
    countdownDisplay: document.getElementById("countdownDisplay"),
    progressBarFill: document.getElementById("progressBarFill"),
    freqValue: document.getElementById("freqValue"),
    freqDesc: document.getElementById("freqDesc"),
    dbValue: document.getElementById("dbValue"),
    dbMeterFill: document.getElementById("dbMeterFill"),
    alertBanner: document.getElementById("alertBanner"),

    recordBtn: document.getElementById("recordBtn"),
    recordBtnText: document.getElementById("recordBtnText"),
    demoBtn: document.getElementById("demoBtn"),
    cancelBtn: document.getElementById("cancelBtn"),

    resultSection: document.getElementById("resultSection"),
    resultStatusBadge: document.getElementById("resultStatusBadge"),
    resultModeTag: document.getElementById("resultModeTag"),
    resultCategoryMeta: document.getElementById("resultCategoryMeta"),
    resultTitle: document.getElementById("resultTitle"),
    resultExplanation: document.getElementById("resultExplanation"),
    resultStepsList: document.getElementById("resultStepsList"),
    resultUrgency: document.getElementById("resultUrgency"),
    shareResultBtn: document.getElementById("shareResultBtn"),
    audioPlayback: document.getElementById("audioPlayback"),
    telemetrySummary: document.getElementById("telemetrySummary"),
    reanalyzeWrap: document.getElementById("reanalyzeWrap"),
    reanalyzeAiBtn: document.getElementById("reanalyzeAiBtn"),

    historySection: document.getElementById("historySection"),
    historyList: document.getElementById("historyList"),
    clearHistoryBtn: document.getElementById("clearHistoryBtn"),

    settingsModal: document.getElementById("settingsModal"),
    closeSettingsBtn: document.getElementById("closeSettingsBtn"),
    apiKeyInput: document.getElementById("apiKeyInput"),
    toggleApiKeyBtn: document.getElementById("toggleApiKeyBtn"),
    modelSelect: document.getElementById("modelSelect"),
    saveSettingsBtn: document.getElementById("saveSettingsBtn"),
    deleteApiKeyBtn: document.getElementById("deleteApiKeyBtn"),
    settingsFeedback: document.getElementById("settingsFeedback"),

    demoModal: document.getElementById("demoModal"),
    closeDemoBtn: document.getElementById("closeDemoBtn"),
    demoList: document.getElementById("demoList"),
    demoUseAiWrapper: document.getElementById("demoUseAiWrapper"),
    demoUseAiCheckbox: document.getElementById("demoUseAiCheckbox")
  };

  const state = {
    selectedCategory: "laptop",
    isBusy: false,
    cancelRequested: false,
    activeCleanup: null,
    lastCapture: null, // { wavBlob, wavBase64, audioUrl, categoryKey, telemetry }
    sharePayload: null,
    visualizer: null
  };

  /* --- Theme Management --- */
  function initTheme() {
    const saved = localStorage.getItem(CONFIG.STORAGE_KEYS.THEME);
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(saved || (prefersDark ? "dark" : "light"));
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(CONFIG.STORAGE_KEYS.THEME, theme);
    els.themeIcon.textContent = theme === "dark" ? "☀️" : "🌙";
    if (state.visualizer && !state.isBusy) {
      state.visualizer.drawIdle();
    }
  }

  /* --- API Key Status Badge --- */
  function updateApiStatusUI() {
    const hasKey = Boolean(GeminiService.getApiKey());
    els.apiStatusBadge.classList.toggle("dot-ready", hasKey);
    els.apiStatusBadge.classList.toggle("dot-muted", !hasKey);
    els.openSettingsBtn.title = hasKey
      ? "Gemini API Key aktif (klik untuk mengubah)"
      : "Belum ada API Key (klik untuk mengatur)";
  }

  /* --- Alerts & State Indicators --- */
  function showAlert(message, isError = false) {
    els.alertBanner.textContent = message;
    els.alertBanner.classList.remove("hidden");
    els.alertBanner.classList.toggle("alert-error", isError);
  }

  function hideAlert() {
    els.alertBanner.classList.add("hidden");
  }

  function setUiState(mode, labelText) {
    els.statusPill.className = "state-pill";
    if (mode === "recording") {
      els.statusPill.classList.add("state-recording");
      els.statusPill.textContent = labelText || "Merekam...";
      els.recordBtn.classList.add("is-recording");
      els.recordBtn.disabled = true;
      els.demoBtn.disabled = true;
      els.cancelBtn.classList.remove("hidden");
    } else if (mode === "analyzing") {
      els.statusPill.classList.add("state-analyzing");
      els.statusPill.textContent = labelText || "Menganalisis...";
      els.recordBtn.classList.remove("is-recording");
      els.recordBtn.disabled = true;
      els.demoBtn.disabled = true;
      els.cancelBtn.classList.add("hidden");
    } else {
      els.statusPill.classList.add("state-idle");
      els.statusPill.textContent = labelText || "Siap Merekam";
      els.recordBtn.classList.remove("is-recording");
      els.recordBtn.disabled = false;
      els.demoBtn.disabled = false;
      els.cancelBtn.classList.add("hidden");
      els.recordBtnText.textContent = "Rekam Suara Mesin (5 Detik)";
    }
  }

  function updateLiveMeters(frame) {
    els.freqValue.textContent = frame.dominantHz > 0 ? `${frame.dominantHz} Hz` : "-- Hz";
    els.freqDesc.textContent = AudioUtils.describeFrequency(frame.dominantHz);
    els.dbValue.textContent = `${frame.db} dB`;
    const pct = Math.max(4, Math.min(100, ((frame.db - 28) / 80) * 100));
    els.dbMeterFill.style.width = `${pct}%`;
  }

  function resetMeters() {
    els.countdownDisplay.textContent = "5.0 dtk";
    els.progressBarFill.style.width = "0%";
    els.freqValue.textContent = "-- Hz";
    els.freqDesc.textContent = "Menunggu suara...";
    els.dbValue.textContent = "-- dB";
    els.dbMeterFill.style.width = "0%";
    state.visualizer.drawIdle();
  }

  function selectCategory(categoryKey) {
    state.selectedCategory = categoryKey;
    els.categoryBtns.forEach((btn) => {
      const isMatch = btn.dataset.category === categoryKey;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-checked", String(isMatch));
    });
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const words = String(text || "").split(/\s+/);
    const lines = [];
    let line = "";

    words.forEach((word) => {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    });

    if (line) lines.push(line);
    return lines;
  }

  function createDiagnosisImage(payload) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Browser tidak dapat membuat gambar hasil diagnosis.");

    const width = 1080;
    const padding = 80;
    const contentWidth = width - padding * 2;
    const diagnosis = payload.diagnosis;
    const status = diagnosis.status_warna || "Kuning";
    const statusColors = {
      Hijau: "#15803d",
      Kuning: "#a16207",
      Merah: "#b91c1c"
    };
    const statusColor = statusColors[status] || statusColors.Kuning;
    const titleLines = (() => {
      ctx.font = "700 48px Arial, sans-serif";
      return wrapCanvasText(ctx, diagnosis.judul_diagnosis, contentWidth);
    })();
    ctx.font = "28px Arial, sans-serif";
    const explanationLines = wrapCanvasText(ctx, diagnosis.penjelasan_awam, contentWidth);
    const steps = (diagnosis.pertolongan_pertama || []).slice(0, 3).map((step) => {
      ctx.font = "25px Arial, sans-serif";
      return wrapCanvasText(ctx, step, contentWidth - 54);
    });
    ctx.font = "26px Arial, sans-serif";
    const urgencyLines = wrapCanvasText(ctx, diagnosis.estimasi_urgensi, contentWidth - 36);

    let contentHeight = 180 + 84 + 56 + titleLines.length * 62 + 44;
    contentHeight += explanationLines.length * 40 + 86;
    steps.forEach((lines) => {
      contentHeight += lines.length * 36 + 26;
    });
    contentHeight += 64 + urgencyLines.length * 38 + 120;
    canvas.width = width;
    canvas.height = contentHeight;

    ctx.fillStyle = "#f3f6fb";
    ctx.fillRect(0, 0, width, canvas.height);
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(0, 0, width, 18);

    let y = 110;
    ctx.fillStyle = "#101828";
    ctx.font = "700 38px Arial, sans-serif";
    ctx.fillText("JejakKaki", padding, y);
    ctx.fillStyle = "#526075";
    ctx.font = "22px Arial, sans-serif";
    ctx.fillText("HASIL PEMERIKSAAN SUARA MESIN", padding + 210, y);

    y = 180;
    ctx.fillStyle = statusColor;
    ctx.fillRect(padding, y - 34, 340, 48);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 23px Arial, sans-serif";
    ctx.fillText(`STATUS ${status.toUpperCase()}`, padding + 18, y - 2);

    y += 84;
    ctx.fillStyle = "#526075";
    ctx.font = "22px Arial, sans-serif";
    ctx.fillText(payload.category, padding, y);

    y += 62;
    ctx.fillStyle = "#101828";
    ctx.font = "700 48px Arial, sans-serif";
    titleLines.forEach((line) => {
      ctx.fillText(line, padding, y);
      y += 62;
    });

    y += 10;
    ctx.fillStyle = "#344054";
    ctx.font = "28px Arial, sans-serif";
    explanationLines.forEach((line) => {
      ctx.fillText(line, padding, y);
      y += 40;
    });

    y += 44;
    ctx.fillStyle = "#101828";
    ctx.font = "700 30px Arial, sans-serif";
    ctx.fillText("Langkah yang disarankan", padding, y);
    y += 50;

    steps.forEach((lines, index) => {
      ctx.fillStyle = "#2563eb";
      ctx.font = "700 25px Arial, sans-serif";
      ctx.fillText(`${index + 1}.`, padding, y);
      ctx.fillStyle = "#344054";
      ctx.font = "25px Arial, sans-serif";
      lines.forEach((line, lineIndex) => {
        ctx.fillText(line, padding + 48, y + lineIndex * 36);
      });
      y += lines.length * 36 + 26;
    });

    y += 14;
    ctx.fillStyle = "#101828";
    ctx.font = "700 26px Arial, sans-serif";
    ctx.fillText("Estimasi urgensi ke teknisi", padding, y);
    y += 44;
    ctx.fillStyle = "#344054";
    ctx.font = "26px Arial, sans-serif";
    urgencyLines.forEach((line) => {
      ctx.fillText(line, padding, y);
      y += 38;
    });

    y += 50;
    ctx.fillStyle = "#667085";
    ctx.font = "20px Arial, sans-serif";
    ctx.fillText("Informasi edukatif; bukan pengganti pemeriksaan teknisi profesional.", padding, y);

    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Gambar hasil diagnosis gagal dibuat."));
      }, "image/png");
    });
  }

  async function shareDiagnosis() {
    if (!state.sharePayload) return;

    try {
      const blob = await createDiagnosisImage(state.sharePayload);
      const file = new File([blob], "hasil-diagnosis-jejakkaki.png", { type: "image/png" });
      const pageUrl = /^https?:$/.test(window.location.protocol)
        ? `${window.location.origin}${window.location.pathname}`
        : "";
      const shareText = [
        `Hasil pemeriksaan JejakKaki: ${state.sharePayload.diagnosis.judul_diagnosis}`,
        `Status: ${state.sharePayload.diagnosis.status_warna}`,
        pageUrl
      ].filter(Boolean).join("\n");

      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({
            files: [file],
            title: "Hasil pemeriksaan JejakKaki",
            text: shareText
          });
          return;
        } catch (error) {
          if (error.name === "AbortError") return;
          throw error;
        }
      }

      const downloadUrl = URL.createObjectURL(blob);
      const downloadLink = document.createElement("a");
      downloadLink.href = downloadUrl;
      downloadLink.download = "hasil-diagnosis-jejakkaki.png";
      downloadLink.click();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      showAlert("Browser ini belum mendukung berbagi gambar langsung. Gambar diagnosis sudah diunduh; lampirkan file PNG tersebut saat mengirim pesan.");
    } catch (error) {
      showAlert(`Gagal menyiapkan gambar untuk dibagikan: ${error.message}`, true);
    }
  }

  /* --- Render Diagnosis Result --- */
  function renderDiagnosis(diagnosis, { modeLabel, categoryKey, telemetry, audioUrl, canReanalyzeWithAi }) {
    const colorKey = (diagnosis.status_warna || "Kuning").toLowerCase();
    state.sharePayload = {
      diagnosis,
      category: CONFIG.CATEGORIES[categoryKey] || "Mesin Harian"
    };
    els.resultSection.classList.remove("hidden", "status-hijau", "status-kuning", "status-merah");
    els.resultSection.classList.add(`status-${colorKey}`);

    const badgeTextMap = {
      hijau: "🟢 Status Hijau — Normal / Aman",
      kuning: "🟡 Status Kuning — Perlu Perhatian",
      merah: "🔴 Status Merah — Segera Periksa"
    };

    els.resultStatusBadge.textContent = badgeTextMap[colorKey] || diagnosis.status_warna;
    els.resultModeTag.textContent = modeLabel;
    els.resultCategoryMeta.textContent = CONFIG.CATEGORIES[categoryKey] || "Mesin Harian";
    els.resultTitle.textContent = diagnosis.judul_diagnosis;
    els.resultExplanation.textContent = diagnosis.penjelasan_awam;

    els.resultStepsList.innerHTML = "";
    (diagnosis.pertolongan_pertama || []).forEach((step) => {
      const li = document.createElement("li");
      li.textContent = step;
      els.resultStepsList.appendChild(li);
    });

    els.resultUrgency.textContent = diagnosis.estimasi_urgensi;

    if (telemetry) {
      els.telemetrySummary.textContent = `Rata-rata: ${telemetry.avgHz} Hz / ${telemetry.avgDb} dB • Puncak: ${telemetry.peakHz} Hz / ${telemetry.peakDb} dB`;
    } else {
      els.telemetrySummary.textContent = "";
    }

    if (audioUrl) {
      els.audioPlayback.src = audioUrl;
      els.audioPlayback.parentElement.classList.remove("hidden");
    } else {
      els.audioPlayback.removeAttribute("src");
      els.audioPlayback.parentElement.classList.add("hidden");
    }

    els.reanalyzeWrap.classList.toggle("hidden", !canReanalyzeWithAi);
    els.resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  /* --- History Management (localStorage) --- */
  function getHistory() {
    try {
      const raw = localStorage.getItem(CONFIG.STORAGE_KEYS.HISTORY);
      const list = JSON.parse(raw || "[]");
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function saveToHistory(entry) {
    const list = getHistory();
    list.unshift({
      ...entry,
      timestamp: new Date().toLocaleString("id-ID", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit"
      })
    });
    localStorage.setItem(CONFIG.STORAGE_KEYS.HISTORY, JSON.stringify(list.slice(0, CONFIG.MAX_HISTORY)));
    renderHistory();
  }

  function renderHistory() {
    const list = getHistory();
    if (!list.length) {
      els.historySection.classList.add("hidden");
      return;
    }

    els.historySection.classList.remove("hidden");
    els.historyList.innerHTML = "";

    list.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-item";

      const left = document.createElement("div");
      left.className = "history-left";

      const title = document.createElement("span");
      title.className = "history-title";
      title.textContent = item.diagnosis.judul_diagnosis;

      const sub = document.createElement("span");
      sub.className = "history-sub";
      sub.textContent = `${item.timestamp} • ${item.modeLabel}`;

      left.appendChild(title);
      left.appendChild(sub);

      const pill = document.createElement("span");
      const c = (item.diagnosis.status_warna || "Kuning").toLowerCase();
      pill.className = `history-pill pill-${c}`;
      pill.textContent = item.diagnosis.status_warna;

      btn.appendChild(left);
      btn.appendChild(pill);

      btn.addEventListener("click", () => {
        renderDiagnosis(item.diagnosis, {
          modeLabel: `${item.modeLabel} (Riwayat)`,
          categoryKey: item.categoryKey,
          telemetry: item.telemetry,
          audioUrl: null,
          canReanalyzeWithAi: false
        });
      });

      els.historyList.appendChild(btn);
    });
  }

  /* --- Core Real Microphone Recording (5 Seconds) --- */
  async function startMicrophoneRecording() {
    if (state.isBusy) return;
    hideAlert();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showAlert(
        "Browser ini belum mendukung akses mikrofon pada halaman ini. Jalankan lewat http://localhost atau coba tombol 'Coba Contoh Suara Bermasalah'.",
        true
      );
      return;
    }

    state.isBusy = true;
    state.cancelRequested = false;

    let stream = null;
    let audioCtx = null;
    let rafId = null;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (audioCtx && audioCtx.state !== "closed") {
        audioCtx.close().catch(() => {});
      }
      state.activeCleanup = null;
    };

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        }
      });
    } catch (err) {
      state.isBusy = false;
      setUiState("idle");
      showAlert(
        `Izin mikrofon tidak dapat diakses (${err.name}). Pastikan izin mikrofon aktif di browser, atau gunakan Mode Simulasi untuk mencoba.`,
        true
      );
      return;
    }

    state.activeCleanup = cleanup;
    setUiState("recording", "Merekam Mikrofon...");

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioCtx();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = CONFIG.FFT_SIZE;
    analyser.smoothingTimeConstant = 0.78;

    const processor = audioCtx.createScriptProcessor(4096, 1, 1);
    const zeroGain = audioCtx.createGain();
    zeroGain.gain.value = 0;

    const pcmChunks = [];
    processor.onaudioprocess = (e) => {
      if (!state.cancelRequested) {
        pcmChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      }
    };

    source.connect(analyser);
    source.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(audioCtx.destination);

    const timeData = new Float32Array(analyser.fftSize);
    const freqData = new Uint8Array(analyser.frequencyBinCount);
    const telemetrySamples = [];
    const startTime = performance.now();

    const finishRecording = async () => {
      const sampleRate = audioCtx.sampleRate;
      cleanup();

      if (state.cancelRequested) {
        state.isBusy = false;
        setUiState("idle");
        resetMeters();
        return;
      }

      setUiState("analyzing", "Memproses Audio...");
      els.recordBtnText.textContent = "Menganalisis Suara...";
      els.countdownDisplay.textContent = "0.0 dtk";
      els.progressBarFill.style.width = "100%";

      try {
        const merged = AudioUtils.mergeFloat32Chunks(pcmChunks);
        const downsampled = AudioUtils.downsampleBuffer(merged, sampleRate, CONFIG.TARGET_SAMPLE_RATE);
        const wavBlob = AudioUtils.encodeWAV(downsampled, CONFIG.TARGET_SAMPLE_RATE);
        const wavBase64 = await AudioUtils.blobToBase64(wavBlob);

        if (state.lastCapture?.audioUrl) {
          URL.revokeObjectURL(state.lastCapture.audioUrl);
        }
        const audioUrl = URL.createObjectURL(wavBlob);
        const telemetry = AudioUtils.summarizeTelemetry(telemetrySamples);

        state.lastCapture = {
          wavBlob,
          wavBase64,
          audioUrl,
          categoryKey: state.selectedCategory,
          telemetry
        };

        await runAnalysisOnLastCapture();
      } catch (err) {
        showAlert(`Terjadi kesalahan saat memproses rekaman: ${err.message}`, true);
      } finally {
        state.isBusy = false;
        setUiState("idle");
      }
    };

    const tick = (now) => {
      if (state.cancelRequested) {
        finishRecording();
        return;
      }

      const elapsed = now - startTime;
      const remainingMs = Math.max(0, CONFIG.RECORD_DURATION_MS - elapsed);
      const pct = Math.min(100, (elapsed / CONFIG.RECORD_DURATION_MS) * 100);

      els.countdownDisplay.textContent = `${(remainingMs / 1000).toFixed(1)} dtk`;
      els.recordBtnText.textContent = `Merekam... (${Math.ceil(remainingMs / 1000)} dtk)`;
      els.progressBarFill.style.width = `${pct}%`;

      analyser.getFloatTimeDomainData(timeData);
      analyser.getByteFrequencyData(freqData);
      state.visualizer.drawLive(timeData, freqData);

      const frame = AudioUtils.analyzeFrame(timeData, freqData, audioCtx.sampleRate, analyser.fftSize);
      telemetrySamples.push(frame);
      updateLiveMeters(frame);

      if (elapsed >= CONFIG.RECORD_DURATION_MS) {
        finishRecording();
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
  }

  async function runAnalysisOnLastCapture() {
    if (!state.lastCapture) return;
    const { wavBase64, audioUrl, categoryKey, telemetry } = state.lastCapture;

    if (GeminiService.getApiKey()) {
      setUiState("analyzing", "Mengirim ke Gemini AI...");
      try {
        const diagnosis = await GeminiService.analyzeAudio({
          wavBase64,
          categoryKey,
          telemetry
        });
        renderDiagnosis(diagnosis, {
          modeLabel: `Gemini AI (${GeminiService.getModel()})`,
          categoryKey,
          telemetry,
          audioUrl,
          canReanalyzeWithAi: false
        });
        saveToHistory({ diagnosis, modeLabel: "Gemini AI", categoryKey, telemetry });
        return;
      } catch (err) {
        showAlert(err.message, true);
      }
    } else {
      showAlert(
        "Gemini API Key belum dimasukkan. Menampilkan ringkasan akustik lokal — masukkan API Key di Pengaturan AI lalu klik 'Analisis Rekaman Ini dengan Gemini AI'."
      );
    }

    const fallback = createLocalFallbackDiagnosis(categoryKey, telemetry);
    renderDiagnosis(fallback, {
      modeLabel: "Analisis Akustik Lokal",
      categoryKey,
      telemetry,
      audioUrl,
      canReanalyzeWithAi: true
    });
  }

  /* --- Core Demo / Simulation Flow (5 Seconds Live Playback) --- */
  async function runDemoScenario(scenario, useGeminiAi) {
    if (state.isBusy) return;
    closeModal(els.demoModal);
    hideAlert();
    selectCategory(scenario.category);

    state.isBusy = true;
    state.cancelRequested = false;
    setUiState("recording", "Simulasi Suara...");

    let audioCtx = null;
    let bufferSource = null;
    let rafId = null;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      try { if (bufferSource) bufferSource.stop(); } catch {}
      if (audioCtx && audioCtx.state !== "closed") {
        audioCtx.close().catch(() => {});
      }
      state.activeCleanup = null;
    };

    try {
      const renderedBuffer = await DemoSimulator.createScenarioBuffer(scenario.id);
      const samples = renderedBuffer.getChannelData(0);
      const wavBlob = AudioUtils.encodeWAV(samples, CONFIG.TARGET_SAMPLE_RATE);
      const wavBase64 = await AudioUtils.blobToBase64(wavBlob);

      if (state.lastCapture?.audioUrl) {
        URL.revokeObjectURL(state.lastCapture.audioUrl);
      }
      const audioUrl = URL.createObjectURL(wavBlob);

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioCtx();
      bufferSource = audioCtx.createBufferSource();
      bufferSource.buffer = renderedBuffer;

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = CONFIG.FFT_SIZE;
      analyser.smoothingTimeConstant = 0.78;

      bufferSource.connect(analyser);
      analyser.connect(audioCtx.destination);
      bufferSource.start(0);

      state.activeCleanup = cleanup;

      const timeData = new Float32Array(analyser.fftSize);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const telemetrySamples = [];
      const startTime = performance.now();

      const finishDemo = async () => {
        cleanup();
        if (state.cancelRequested) {
          state.isBusy = false;
          setUiState("idle");
          resetMeters();
          return;
        }

        const telemetry = AudioUtils.summarizeTelemetry(telemetrySamples);
        state.lastCapture = {
          wavBlob,
          wavBase64,
          audioUrl,
          categoryKey: scenario.category,
          telemetry
        };

        els.countdownDisplay.textContent = "0.0 dtk";
        els.progressBarFill.style.width = "100%";

        if (useGeminiAi && GeminiService.getApiKey()) {
          setUiState("analyzing", "Menguji di Gemini AI...");
          els.recordBtnText.textContent = "Menganalisis Sampel di Gemini AI...";
          try {
            const aiDiag = await GeminiService.analyzeAudio({
              wavBase64,
              categoryKey: scenario.category,
              telemetry
            });
            renderDiagnosis(aiDiag, {
              modeLabel: `Demo + Gemini AI (${GeminiService.getModel()})`,
              categoryKey: scenario.category,
              telemetry,
              audioUrl,
              canReanalyzeWithAi: false
            });
            saveToHistory({ diagnosis: aiDiag, modeLabel: "Demo + Gemini AI", categoryKey: scenario.category, telemetry });
          } catch (err) {
            showAlert(`Gagal uji Gemini AI (${err.message}). Menampilkan diagnosis simulasi bawaan.`, true);
            renderDiagnosis(scenario.mockDiagnosis, {
              modeLabel: "Mode Simulasi Demo",
              categoryKey: scenario.category,
              telemetry,
              audioUrl,
              canReanalyzeWithAi: true
            });
          }
        } else {
          renderDiagnosis(scenario.mockDiagnosis, {
            modeLabel: "Mode Simulasi Demo",
            categoryKey: scenario.category,
            telemetry,
            audioUrl,
            canReanalyzeWithAi: true
          });
          saveToHistory({
            diagnosis: scenario.mockDiagnosis,
            modeLabel: "Simulasi Demo",
            categoryKey: scenario.category,
            telemetry
          });
        }

        state.isBusy = false;
        setUiState("idle");
      };

      const tick = (now) => {
        if (state.cancelRequested) {
          finishDemo();
          return;
        }

        const elapsed = now - startTime;
        const remainingMs = Math.max(0, CONFIG.RECORD_DURATION_MS - elapsed);
        const pct = Math.min(100, (elapsed / CONFIG.RECORD_DURATION_MS) * 100);

        els.countdownDisplay.textContent = `${(remainingMs / 1000).toFixed(1)} dtk`;
        els.recordBtnText.textContent = `Memutar Contoh... (${Math.ceil(remainingMs / 1000)} dtk)`;
        els.progressBarFill.style.width = `${pct}%`;

        analyser.getFloatTimeDomainData(timeData);
        analyser.getByteFrequencyData(freqData);
        state.visualizer.drawLive(timeData, freqData);

        const frame = AudioUtils.analyzeFrame(timeData, freqData, audioCtx.sampleRate, analyser.fftSize);
        telemetrySamples.push(frame);
        updateLiveMeters(frame);

        if (elapsed >= CONFIG.RECORD_DURATION_MS) {
          finishDemo();
        } else {
          rafId = requestAnimationFrame(tick);
        }
      };

      rafId = requestAnimationFrame(tick);
    } catch (err) {
      cleanup();
      state.isBusy = false;
      setUiState("idle");
      showAlert(`Gagal memutar simulasi: ${err.message}`, true);
    }
  }

  /* --- Modals --- */
  function openModal(modalEl) {
    modalEl.classList.remove("hidden");
  }

  function closeModal(modalEl) {
    modalEl.classList.add("hidden");
  }

  function openSettingsModal() {
    els.apiKeyInput.value = GeminiService.getApiKey();
    els.apiKeyInput.type = "password";
    els.toggleApiKeyBtn.textContent = "Lihat";
    els.modelSelect.value = GeminiService.getModel();
    els.settingsFeedback.classList.add("hidden");
    openModal(els.settingsModal);
  }

  function openDemoModal() {
    const hasKey = Boolean(GeminiService.getApiKey());
    els.demoUseAiWrapper.classList.toggle("hidden", !hasKey);
    els.demoUseAiCheckbox.checked = false;

    els.demoList.innerHTML = "";
    DEMO_SCENARIOS.forEach((sc) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "demo-option";

      const top = document.createElement("div");
      top.className = "demo-option-top";

      const title = document.createElement("span");
      title.className = "demo-option-title";
      title.textContent = sc.label;

      const badge = document.createElement("span");
      badge.className = `history-pill pill-${sc.badgeColor.toLowerCase()}`;
      badge.textContent = sc.badgeColor;

      top.appendChild(title);
      top.appendChild(badge);

      const desc = document.createElement("span");
      desc.className = "demo-option-desc";
      desc.textContent = sc.shortDesc;

      btn.appendChild(top);
      btn.appendChild(desc);

      btn.addEventListener("click", () => {
        runDemoScenario(sc, els.demoUseAiCheckbox.checked);
      });

      els.demoList.appendChild(btn);
    });

    openModal(els.demoModal);
  }

  /* --- Bootstrap & Event Listeners --- */
  function init() {
    state.visualizer = new WaveformVisualizer(els.waveformCanvas);
    initTheme();
    updateApiStatusUI();
    renderHistory();

    // Theme toggle
    els.themeToggleBtn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme");
      applyTheme(current === "dark" ? "light" : "dark");
    });

    // Category selection
    els.categoryBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.isBusy) selectCategory(btn.dataset.category);
      });
    });

    // Record, Demo & Cancel
    els.recordBtn.addEventListener("click", startMicrophoneRecording);
    els.demoBtn.addEventListener("click", openDemoModal);
    els.shareResultBtn.addEventListener("click", shareDiagnosis);
    els.cancelBtn.addEventListener("click", () => {
      state.cancelRequested = true;
    });

    // Re-analyze captured clip with Gemini AI
    els.reanalyzeAiBtn.addEventListener("click", async () => {
      if (!state.lastCapture) return;
      if (!GeminiService.getApiKey()) {
        openSettingsModal();
        return;
      }
      state.isBusy = true;
      hideAlert();
      await runAnalysisOnLastCapture();
      state.isBusy = false;
      setUiState("idle");
    });

    // History clear
    els.clearHistoryBtn.addEventListener("click", () => {
      localStorage.removeItem(CONFIG.STORAGE_KEYS.HISTORY);
      renderHistory();
    });

    // Settings Modal events
    els.openSettingsBtn.addEventListener("click", openSettingsModal);
    els.closeSettingsBtn.addEventListener("click", () => closeModal(els.settingsModal));
    els.toggleApiKeyBtn.addEventListener("click", () => {
      const isHidden = els.apiKeyInput.type === "password";
      els.apiKeyInput.type = isHidden ? "text" : "password";
      els.toggleApiKeyBtn.textContent = isHidden ? "Sembunyi" : "Lihat";
    });

    els.saveSettingsBtn.addEventListener("click", () => {
      GeminiService.setApiKey(els.apiKeyInput.value);
      GeminiService.setModel(els.modelSelect.value);
      updateApiStatusUI();
      els.settingsFeedback.textContent = "Pengaturan berhasil disimpan di browser Anda.";
      els.settingsFeedback.classList.remove("hidden");
      setTimeout(() => closeModal(els.settingsModal), 750);
    });

    els.deleteApiKeyBtn.addEventListener("click", () => {
      GeminiService.setApiKey("");
      els.apiKeyInput.value = "";
      updateApiStatusUI();
      els.settingsFeedback.textContent = "API Key telah dihapus dari localStorage.";
      els.settingsFeedback.classList.remove("hidden");
    });

    // Demo Modal events
    els.closeDemoBtn.addEventListener("click", () => closeModal(els.demoModal));

    // Tutup modal saat klik backdrop atau tekan Escape
    [els.settingsModal, els.demoModal].forEach((modal) => {
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeModal(modal);
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeModal(els.settingsModal);
        closeModal(els.demoModal);
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
