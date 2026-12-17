(() => {
  "use strict";

  const CARD_TAG = "grafik-tehnik";
  // Name used up to Alpha 0.5.1; still registered so existing dashboards keep working.
  const LEGACY_TAG = "svitla-ryska-card";
  const EDITOR_TAG = "grafik-tehnik-editor";
  const VERSION = "Alpha 0.9.2";
  const SLOTS_PER_DAY = 48;
  const MINUTES_PER_SLOT = 30;
  const MINUTES_PER_DAY = SLOTS_PER_DAY * MINUTES_PER_SLOT;
  const USER_DATA_KEY = "svitla_ryska_card";
  const SELECTION_TIMEOUT = 8000;
  const KYIV_CLOCK = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });

  const DEFAULTS = {
    title: "Графік відключень",
    location: "Миколаїв",
    show_tomorrow: true,
    auto_locations: true,
  };
  const VIEW_DEFAULTS = { shape: "band", palette: "olive", theme: "auto", planned_shade: "dark", support: "show", tomorrow: "auto", place: "", frame: "on", compact: "off", saved_at: 0 };
  const VIEW_OPTIONS = {
    shape: ["band", "pills", "cubes"],
    palette: ["olive", "graphite"],
    theme: ["auto", "light", "dark"],
    planned_shade: ["dark"],
    support: ["show", "hide"],
    tomorrow: ["show", "hide", "auto"],
    frame: ["on", "off"],
    compact: ["off", "on"],
  };

  const SLOT_SHORT = { live: "Світло є", possible: "Можливе", planned: "Планове", missing: "Немає даних" };
  const SLOT_LABELS = {
    live: "Світло є за графіком",
    possible: "Можливе відключення",
    planned: "Планове відключення",
    missing: "Немає графіка",
  };
  const SCHEDULE_NOTES = {
    unpublished: "Графік ще не опубліковано",
    emergency: "Аварійні обмеження",
    stale: "Графік застарів",
    invalid: "Некоректний графік",
    not_found: "Чергу не знайдено",
    connection_error: "Збій оновлення графіка",
  };

  // Surfaces match the screen of «Deye · LCD ТЕХНіКА»; frame colours are shared.
  const PALETTES = {
    olive: {
      name: "Олива",
      frame: { frame: "#2a2d30", frameEdge: "#4c5054" },
      shades: {
        dark: { dark: "#0c0d0e", mid: "#2c312b" },
        light: { dark: "#22261f", mid: "#353b30" },
      },
      dark: {
        sf: "#1a1c1e", popbg: "#24272a", edge: "#383c40", ink: "#f2f3ef", quiet: "#aeb3ad",
        fc: "#111315", fcink: "#ffcc1f", live: "#ffcc1f", onlive: "#3a2f0a",
        pos: "#ffcc1f", posS: "#b08a14", off: "#2a2e30", ring: "#464b4f",
      },
      light: {
        sf: "#e3e6e2", popbg: "#f1f3f0", edge: "#b7bcb4", ink: "#1b1e1a", quiet: "#454b43",
        fc: "#d5d9d3", fcink: "#6b4f00", live: "#ffc20e", onlive: "#3a2f0a",
        pos: "#ffc20e", posS: "#b08300", off: "#cfd3cc", ring: "rgba(0,0,0,.22)",
        past: "rgba(227,230,226,.55)",
      },
    },
    graphite: {
      name: "Графіт",
      frame: { frame: "#26292c", frameEdge: "#4d5359" },
      shades: {
        dark: { dark: "#0f1113", mid: "#2c3135" },
        light: { dark: "#1f2326", mid: "#353a3e" },
      },
      dark: {
        sf: "#1d2124", popbg: "#272c30", edge: "#3a4045", ink: "#f1f3f4", quiet: "#a8aeb3",
        fc: "#14171a", fcink: "#ffcc1f", live: "#ffcc1f", onlive: "#3a2f0a",
        pos: "#ffcc1f", posS: "#b08a14", off: "#2c3236", ring: "#4a5156",
      },
      light: {
        sf: "#e4e7e9", popbg: "#f2f4f5", edge: "#b9bfc3", ink: "#15181a", quiet: "#444a4f",
        fc: "#d6dadd", fcink: "#6b4f00", live: "#ffc20e", onlive: "#3a2f0a",
        pos: "#ffc20e", posS: "#b08300", off: "#d0d5d8", ring: "rgba(0,0,0,.22)",
        past: "rgba(228,231,233,.55)",
      },
    },
  };

  // «Рамка» is shared with «Deye · LCD ТЕХНіКА»: one browser key plus a window event.
  // «Згорнуто / розгорнуто» belongs to this device only (phone vs wall tablet).
  const COMPACT_KEY = "grafik-tehnik:compact";
  function readCompact() {
    try {
      const value = localStorage.getItem(COMPACT_KEY);
      return value === "on" || value === "off" ? value : null;
    } catch (error) {
      return null;
    }
  }
  function writeCompact(value) {
    try {
      localStorage.setItem(COMPACT_KEY, value);
    } catch (error) {
      // Storage can be unavailable in private browsing.
    }
  }

  // Optional «is there power right now» sensor: true / false / null (unknown).
  function powerState(hass, id) {
    const st = id ? hass?.states?.[id] : null;
    if (!st) return null;
    const value = String(st.state ?? "").toLowerCase();
    if (["on", "true", "connected", "online", "yes", "1"].includes(value)) return true;
    if (["off", "false", "disconnected", "offline", "no", "0"].includes(value)) return false;
    const number = Number(value);
    if (value !== "" && Number.isFinite(number)) {
      return st.attributes?.unit_of_measurement === "V" ? number >= 100 : number > 0;
    }
    return null;
  }

  // When the schedule was last updated, as a Date (or null).
  function updatedAt(hass, place) {
    const states = hass?.states ?? {};
    const candidates = [states[place.updated]?.state, states[place.today]?.attributes?.updated,
      states[place.event]?.state, states[place.today]?.last_changed];
    for (const value of candidates) {
      if (!value || !/\d{4}-\d{2}-\d{2}/.test(String(value))) continue;
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) return date;
    }
    return null;
  }

  const FRAME_KEY = "tehnika-cards:frame";
  const FRAME_EVENT = "tehnika-cards-frame";
  function readFrame() {
    try {
      const value = localStorage.getItem(FRAME_KEY);
      return value === "off" ? "off" : value === "on" ? "on" : null;
    } catch (error) {
      return null;
    }
  }
  function writeFrame(value) {
    try {
      localStorage.setItem(FRAME_KEY, value);
    } catch (error) {
      // Storage can be unavailable in private browsing; the event still syncs this page.
    }
    window.dispatchEvent(new CustomEvent(FRAME_EVENT, { detail: value }));
  }

  const MODE_VARS = {
    dark: {
      tickD: "rgba(0,0,0,.42)", tickL: "rgba(255,255,255,.22)", tickO: "rgba(255,255,255,.07)",
      past: "rgba(0,0,0,.45)", lo: "#111111", bd: "#f5f5f0", bdi: "#1d1d1d", shadow: "rgba(0,0,0,.45)",
      glow: "rgba(255,204,31,.55)", bulbEdge: "#a3ad95",
      em: "#ff8a50", emSoft: "rgba(255,138,80,.14)", emLine: "rgba(255,138,80,.45)",
      gr: "#2bff7f", grGlow: "rgba(43,255,127,.4)",
    },
    light: {
      tickD: "rgba(0,0,0,.34)", tickL: "rgba(255,255,255,.28)", tickO: "rgba(0,0,0,.08)",
      lo: "#555555", bd: "#2a2f33", bdi: "#ffffff", shadow: "rgba(0,0,0,.2)",
      glow: "rgba(255,170,0,.45)", bulbEdge: "rgba(0,0,0,.35)",
      em: "#c2410c", emSoft: "rgba(234,88,12,.12)", emLine: "rgba(194,65,12,.45)",
      gr: "#0e8f47", grGlow: "rgba(14,143,71,.3)",
    },
  };

  const SUPPORT = {
    jar: "https://send.monobank.ua/jar/9TWGTUBwUd",
    channel: "https://www.youtube.com/@TEXHiKA2024",
    card: "4874 1000 2589 7359",
    goal: "50 000 ₴",
    qrSize: 37,
    qrPath: "M4 4h7v1h-7zM12 4h1v1h-1zM17 4h1v1h-1zM19 4h2v1h-2zM26 4h7v1h-7zM4 5h1v1h-1zM10 5h1v1h-1zM12 5h1v1h-1zM15 5h2v1h-2zM23 5h2v1h-2zM26 5h1v1h-1zM32 5h1v1h-1zM4 6h1v1h-1zM6 6h3v1h-3zM10 6h1v1h-1zM12 6h2v1h-2zM16 6h1v1h-1zM18 6h1v1h-1zM20 6h5v1h-5zM26 6h1v1h-1zM28 6h3v1h-3zM32 6h1v1h-1zM4 7h1v1h-1zM6 7h3v1h-3zM10 7h1v1h-1zM12 7h3v1h-3zM16 7h1v1h-1zM18 7h3v1h-3zM22 7h2v1h-2zM26 7h1v1h-1zM28 7h3v1h-3zM32 7h1v1h-1zM4 8h1v1h-1zM6 8h3v1h-3zM10 8h1v1h-1zM13 8h2v1h-2zM16 8h2v1h-2zM20 8h1v1h-1zM22 8h1v1h-1zM24 8h1v1h-1zM26 8h1v1h-1zM28 8h3v1h-3zM32 8h1v1h-1zM4 9h1v1h-1zM10 9h1v1h-1zM12 9h3v1h-3zM17 9h1v1h-1zM20 9h1v1h-1zM22 9h2v1h-2zM26 9h1v1h-1zM32 9h1v1h-1zM4 10h7v1h-7zM12 10h1v1h-1zM14 10h1v1h-1zM16 10h1v1h-1zM18 10h1v1h-1zM20 10h1v1h-1zM22 10h1v1h-1zM24 10h1v1h-1zM26 10h7v1h-7zM14 11h2v1h-2zM18 11h2v1h-2zM21 11h3v1h-3zM4 12h2v1h-2zM8 12h3v1h-3zM14 12h1v1h-1zM16 12h1v1h-1zM20 12h3v1h-3zM24 12h1v1h-1zM27 12h1v1h-1zM29 12h4v1h-4zM4 13h1v1h-1zM7 13h1v1h-1zM9 13h1v1h-1zM11 13h1v1h-1zM17 13h2v1h-2zM20 13h3v1h-3zM26 13h1v1h-1zM28 13h5v1h-5zM6 14h1v1h-1zM10 14h2v1h-2zM13 14h2v1h-2zM18 14h3v1h-3zM22 14h1v1h-1zM27 14h1v1h-1zM32 14h1v1h-1zM5 15h2v1h-2zM8 15h1v1h-1zM12 15h2v1h-2zM16 15h1v1h-1zM19 15h1v1h-1zM21 15h5v1h-5zM29 15h1v1h-1zM31 15h2v1h-2zM5 16h3v1h-3zM10 16h3v1h-3zM15 16h1v1h-1zM17 16h2v1h-2zM20 16h2v1h-2zM24 16h2v1h-2zM31 16h1v1h-1zM4 17h1v1h-1zM6 17h1v1h-1zM11 17h4v1h-4zM16 17h1v1h-1zM18 17h1v1h-1zM20 17h3v1h-3zM26 17h7v1h-7zM6 18h6v1h-6zM15 18h5v1h-5zM24 18h1v1h-1zM27 18h4v1h-4zM32 18h1v1h-1zM4 19h1v1h-1zM7 19h3v1h-3zM11 19h1v1h-1zM13 19h1v1h-1zM15 19h1v1h-1zM17 19h1v1h-1zM21 19h1v1h-1zM26 19h1v1h-1zM28 19h1v1h-1zM31 19h2v1h-2zM4 20h2v1h-2zM7 20h1v1h-1zM9 20h3v1h-3zM14 20h1v1h-1zM16 20h2v1h-2zM21 20h1v1h-1zM23 20h3v1h-3zM31 20h1v1h-1zM4 21h1v1h-1zM6 21h2v1h-2zM9 21h1v1h-1zM13 21h2v1h-2zM17 21h2v1h-2zM20 21h1v1h-1zM22 21h1v1h-1zM26 21h4v1h-4zM31 21h2v1h-2zM6 22h2v1h-2zM10 22h3v1h-3zM14 22h1v1h-1zM19 22h1v1h-1zM21 22h1v1h-1zM30 22h1v1h-1zM32 22h1v1h-1zM6 23h4v1h-4zM13 23h2v1h-2zM16 23h1v1h-1zM18 23h1v1h-1zM21 23h3v1h-3zM31 23h2v1h-2zM4 24h2v1h-2zM8 24h6v1h-6zM15 24h1v1h-1zM17 24h2v1h-2zM20 24h2v1h-2zM23 24h7v1h-7zM32 24h1v1h-1zM12 25h1v1h-1zM16 25h1v1h-1zM20 25h1v1h-1zM23 25h2v1h-2zM28 25h1v1h-1zM32 25h1v1h-1zM4 26h7v1h-7zM13 26h1v1h-1zM15 26h6v1h-6zM23 26h2v1h-2zM26 26h1v1h-1zM28 26h3v1h-3zM32 26h1v1h-1zM4 27h1v1h-1zM10 27h1v1h-1zM12 27h1v1h-1zM15 27h1v1h-1zM17 27h1v1h-1zM19 27h1v1h-1zM21 27h1v1h-1zM23 27h2v1h-2zM28 27h1v1h-1zM4 28h1v1h-1zM6 28h3v1h-3zM10 28h1v1h-1zM12 28h2v1h-2zM16 28h2v1h-2zM20 28h10v1h-10zM31 28h1v1h-1zM4 29h1v1h-1zM6 29h3v1h-3zM10 29h1v1h-1zM14 29h1v1h-1zM17 29h2v1h-2zM20 29h3v1h-3zM25 29h1v1h-1zM32 29h1v1h-1zM4 30h1v1h-1zM6 30h3v1h-3zM10 30h1v1h-1zM14 30h1v1h-1zM19 30h1v1h-1zM22 30h4v1h-4zM29 30h4v1h-4zM4 31h1v1h-1zM10 31h1v1h-1zM12 31h1v1h-1zM16 31h1v1h-1zM18 31h5v1h-5zM24 31h1v1h-1zM28 31h2v1h-2zM31 31h2v1h-2zM4 32h7v1h-7zM12 32h4v1h-4zM17 32h6v1h-6zM24 32h1v1h-1zM26 32h1v1h-1zM28 32h1v1h-1zM31 32h1v1h-1z",
  };
  const VIDEOS = [
    { url: "https://www.youtube.com/watch?v=N0gaXP3Mi6o", title: "Локальний моніторинг Deye", img: "data:image/webp;base64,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" },
    { url: "https://www.youtube.com/watch?v=uT5b7VNqiP8", title: "Батарея Deye FE 16C", img: "data:image/webp;base64,UklGRnIjAABXRUJQVlA4IGYjAADwjACdASpAAbQAPpVCm0olo6MpKPW8QSASiWNudzrpmND+DvWfx/MfjLpDzZ9o38z7lfiR69PMI/VDqDeY/9r/S0/ar32fqz+rnwAf0n+m//PsSf2m9hTyzv20+G3+1/7P0tcIW5TfofDH8e+l/yv95/cD/C+4B/RecrrH/T+iX8x+9P6f/Dfu37Q/6P8u/Qn5Wah35D/Rf9F+bHCk2z9Av3I+vf8P/BeNf/t/4P1U+xn/R/unwA/zX+v/8H2K/3PiL/hP+j7A382/u//i/w/so/WXo8+p//f/pvgS/nv91/7vZRPa+6lho9k/KSWT2wAt6uH0XazYT2Q4ENrxqniQPHVXBslS2Tln/hNVrCqpl9O0sQDcacgN29maCbxmiU3TRHV+Hg2IkxTEA/mZkC4z8rbfsDFK9C6tkbjIyOftmbyjuHjuVwpCPzmZxq8vDUDUUiRTA00QQG5ts5YkhaHEb+YuZ+Rmccy5r4SH2Ea7pYCNoDFpHOY4TGd+5Eeb3bJCk40QuyEzNGbUK5ljlUC4XV0oZBQtLIsamJvupksGjWGDo41/7hliSfDsNCOanzcsXt/iKKgmFXBHA8AOym3yfJZypTig5r41K82WA027EvUM9VJAHl7F6bcGHKR1+Z5kn456GAM7uXFGecAgFWMBxR65+rMMj1U9KUOSEstoyxxLuE9SDJMg9nhScAT3TrvS1O981iXL28VKGcVBHbB7ctuj8pTIJ5SZZbMi/94I5Btr80gFtg041rdDjPWDscf+Nsf40fg4UxJ9gcZG+SCvFY2qT2L6+FeBQfm7EBHc/t/vqIPQMCViQUyyyvyuTiOgHCGVOguLhzW+8tE3iK7FoHfanPgGJH5c076FTeaRREBN9zVNFVvz2wl/cMZGeusLt0KMsrxTi+QknQWO5CbdK+WaqvofYxlg2VLNVVL+XdPUWUnJnw0vzGjX+JlGugcTKDvsGXJf1cdzbI4xQ/6WaY9OtjEuUISzuuR7xgXF7cmCeGRtb8rELdJBrBdOyf4Tf4KNXbDkG6z4KKEbE6d6s5M1XHdeIEdMdx670qbfshJ2wy/YESzOyX6pI4M5ktjBRv+UTdwUXhlPn1H1BWezERy6lVSQ4KHJGRg+5IAjDg0BTjlOMyvMHwPid8rNP7CSgM3gSuMSVIFg0RvnzukxD70Y0qum28OevHi77hjr5QEUYqV5oQWKVAaOw1KNiTm5yZRtmcwkLQZluzA3rS9FoEReNXNKnvrawuvpnAYYn747U2YxYyNL0Ef2kIOsVKY/WQ/E8bKn99Oc4gY6Y3fZ7OEu6SY+SL9JDrynKDs2kJkwP8qPHl7R4nau/KS05BN432IsSQyKTEI0Jnz613FmUkTT7xxNN6NRTw5bYINq+uMvA/cNmiti3iS9neFl9gjiqY2Z4wI3CB2xuVe0b/IRgjsRqUmyt8ETihU9vG55MTDGXQRlpXzWL69EfS6IIUDXs6SaXsFphRlT/Jfb6rJa4M3xU/qdhLz+VdEIQxt2AAD++g+k5hwoM6XRMeX6dtfXD+jTXUHiha579SNOh+Y8SwlatwxVfm7Pvaee00xCj9BeojPfHiabSZewOzNl/AKgeN62euGiTNAz63DrzXh87cr41I8/E3qyKvSa+CnQ0DJR+U8882nO5/ByXbfxMlzzJdW8PtLb0dmMou5RW0Y9eq6S8yI0Lml6gPOuasrC9jfMPUTKi1yQu/Ev9O+/tcLf/a6CP6kvSR7eGLt2TepL8mtZ2cPBiwpYT8jvG4KcmgjVuFAcG0NWPed1G7VB+UjkvwDRYLLHHWOorR0PWy3Mf1/BMF1y5D3YJiN1GRk+JPJEg7Lu0hnZ49gygeWfoy0nMDXScuBnAnE06bpA0Vl5XCRrktNyyN2st/2KR+59B3+XevXvs4tkPsWu9VH2Hrynv/opqKSpe/7mxMpJPyQqF4FOaeQOlufgPocHn0cBiOxUKbCKPnbk3LtLDnEhpfVX0jHwG6+hKTQabJQMBAM9Fr8gEQkJv9E9QmzAex39YbTIDCp1lDlE4u4y/+COEVmEFdDrM37i+c3VhmsJPALmVHJwTR4YLitmpOZLMXfvuLD3H5PfFM8yrATqmL5JGkB1+DDSfxfBABhA8NOfg+7m9zpCxy0gYRvbnh8wayNqV++/6dncttCR1IG+ozGV6Xz7Fk2wp6QZibrh+1O1fEVcbemgyGDcru/9tCf1Mt7hG83iyGi/Y6XpJBYb78ph2r09rD5yQzetDT+negU7VNXWfRbfiIUA7kScgusqJT+60KuqlrfjQjDBPCCtmz+wDCZZneC2VMIsmZbTmmHG0TPazHWEMR8IOgL1imtHoZ5pqVgI2jdqJSYXDynj8SKJW3XRmsn8sXQAYRQIrt3VqXRWOpW68+M89hfXEKm5casItegNPj0shJ2qtM/zrnuH2LMOQENpl1zWct5NhjAYxZ4wA4fYaxxgWpt1SRAY6ScPMntt/Z6Iv3le12EqtIGsfCC6LidlMsVFivBCkYrzoFT1GMXZs2thBBdb+H0l/Aja/K9LWiDbdk6STDKK7RZ6YhzsDt5F6JL0jhEcRUPJXPTT+nOVWDzrA4sPFCG2DosIjotkt6Ze+dz2U3w8iFsi4QhXJMpZKO6+oWb037IkMGvcXcfd3lH7Er7rdItQHEDcnSR20ccP6rqO0gg7TL55qLbvbt/03E80K0l10TeMRmkn7zLFSetUqbxB2PJXZ5cY/zTaTnQtHEmp5v1ZCaR+CoAnywnwJpPhcRmVj+l5FIC9DoqihDoSfkzcrXghj0oswT1MfJhGaI+EL9ydOIodYyVDroankgbDgtwq2ZMpv41DNOF0CL90u37BgujGdYTIyGqevb6FuN7GVZZSCq1hjjo07NDWv/4Vk4r8VhKIP/1S+tshqB6dhGjbTiz5M5o30qMB/dmcen+fi9tF363I6xg6t4pJqXnLX4LSA+4wSXpSy8DNMZRny/ogJs63pxJrcj68W3qjcnHr2krMRdjr39AaiCrRC/iY3EYbdnnhpr+1oAYz8eb3AWz1hGwpDvck/t5iL2p5vsjNiv5pYBP/VqcVGbDCt+6AAxxdNa+tb6BR+KrBzms0f6G4TRYm6G6KN5xsPtDuS/vijc5MMsofhdgApNtseh5vdowCEg05P6WUrZslt1MzTtJteF96M4//23D1bgGKIoLEP8eAz5TGiAMt/spW+F0zc67DHX44FKST5vk0QCZHv6jXHkB6Tb3U7svgKppKyAb/MQvQAfpQCtJA8K4ahUnh8DvW0YaM8pDJtovEqy7dE9NSTEPVZkzqepkWeynyav/D62frOGTpNVZZ6FJfxz/cjWyaYmI+2ye1DjFTkmcXkOkafMvZHHtbX+1xvnZGO/h/ar7W825/GFdQkc5tY/NZXAJVxMvQwpDAO/aErKSfa/KojimIUYsWBXrBHOJnFr7NE9Zve/LmB1XVSAELKAFJ12HGm/WOle9CFd+3zgynVDCmsZPCBlT+iGFjbV54l1hQdeWfJxtB+83H0LxHtR+kmevv4cQeepHbLer9sKEcIrRU//fu351WlKddWeAyQJfxAegqgbGXG6Tbsb6j/GV6r+Zuo4Qe//Iz2KFnj2bjcA8yXWFWm7u5BxcTGDiitUiQF+UUQhcc4xixav0QbVAhvRi8RGLidSkcbboe2Q6ba8O/tK24JNGPASfUYW/vaPJKIry3F0UqywchQ3XvJ//Ad7hWlyji/bhMtEeyZeMMA2e4DQ3y58VYXAesInKcuw1VdXSHYumZo5hoiIT61AJCY9PwUFiBY5qz4diXcfE9ouHqwx2ZrPOHtu5dA7RUIpdY8LMXgWMF9sOAiuRdccPONPWLGtWQ4VTgiA2dXO/LLrAcSxHeLbDoioksd3IAdxeamFdZJH+9wvMeDcW9DCkpJoyUARwQYKvkrtNFdo2PYEM7ECP+jA8h3FBynkC8cpkJKUrucpEbXQIeLhCDmUOtYUJJmS2TAR1tAuK5/yYgC/prV31rL45FKvhqxYDslaGYmVA4zN5TGiLAF8951Ee7cfdla5rvk++G09InYkJEJfg7xNoPLNqEVOB3wtSzmICygbZ1SKH5JkbfmcChD1cMm/+yA4K0aa+H8NMU9MTJUQ2pNc0+hnW7skXJlhu5ZbTe7HQSou3RHCBMDJYdvA4bRWVhFpPyoHMqJIU/6lZ3+4f3X7B1mFI732MN1B69gG8yQ1Wyt6QxUO6DbzxWOViw9U8/CNlVqDQnXnNq80urr323sDg9g6ymp0vh6nozSFfqGKiOKsXz9651sGZZcktHs8t733v9mw3Ls1+VjIgmqrOt1fAiIZeYr7LKeXlrIH4Ocb1lPuDbvQMutGQlrKtYWm0GJvI6jOvVR8bXX2nUk5RGC9o/+96xRcu0HhosjctQcmstGeDVzdHBf3Z3IHfUiFJ6yQlxc4PH2ZF6Qc+8TWg2zpe2i+5C9tAhq8BMJnlzt2zy70xOulEx19YPdwtJCCNdA7A1fMlEIl7T/Asc1GicnmaRsHT05wWvtyzRSXbBpTGruTwabrFiyTYdS5C87V3cqYpaFNlMa5s3AWQ3fYxmtQ3XAzdBu+Vcqo5Tv/qnUP2MgdaqT58Io6RJnKFZZ0ld1+63VbECQ/FqxRjYn9Q3vmSnwORlh+T2Dezq9AOCZngMLx8rCKJZtJhwhP3dLJeaaqDFHqHP1JFV37rRMZNvQL8K5Uh4r3bpmz4jcb8WKC4ZxfEoejq4cSV6x3D8Mw+nxKyihkYsoCXBw1G+QDCVy7TL1R6+zFe0hMMm73/WKd6yP7Yyw2Lechj/XYdcAgptdaNBf4XCX/uHiFSMJSa3gWCTKZFcJ+X7KLkDgwjcjAMWJjss8tf9lfqVXCXjKJs8kz2wcNYx7cVDq0HdMik/OAtWMgOht0c5yHkyh9AOL+1p0Ji/J1HfnFPpsVcDLG1yhAV7DPpp5UuAmGnqHeVJkgROubD8BqeRmCl20O14HHIj5dTi/h0uAyDBZgJqmza3GYewE0mbf0OeMaYHnOd2nn9hZZvADT7hfDSUAC2mvkMXl7jlXGKBuWzPHKaKyimxvj9xr15pKDZqWzNuyd7suDAYcZ9chp1fykeC5sjLwc0rHoG4hZYlSCcK/aLfvfb3yvq93m0Lb3sM0Iwbw6tp9EhAunbWyO5Yx1W1BV5ZCbXvK/+69TAKInPOHmTPJDKNOCg/rtuXYKaBsXYs7yS0fx7Romqyil45QsCGLhFU5mQNvtOJuop/x2rt8kGIgQ8895mvfBtBWFzqxjX1YQsoRVPthkDsqsvQahJ+kt6DcL3vZFDva1NjQBn/irLLhCHVKJnSdrA/6jNzn+zVKegTfmpKwAHJS6u5MhfejS3OJcyAydZQb4fIhU6IAB42vOisWVCrEhMZ2vU21UDs6Myp9rmxmbuMFgvVXwvsarHqsmH9NAusw35mzc+N/oz/l0ypZajkzKxnDAfWoXtwya1QrTM/bvOUaJGrZTycOWmQ58dAWXqJveDarNhUR60KEpdlg3zu+woWNYyfZ5e07nppkI5Xp4AQ74aF88JdIkzASScp08QZX+h7icKYh8epsdUGfodtZvcf+nUZj3QtnqaxruazoMrbbIFdf0Pdi6YHD2vXB2l2DCTotXB3XRYNvYhAwmc+Ji2Tdmei+T/rCi/qGnLTLqVa8jZa5xZj4za6VONyorjwCz+IOMCYRSVM8c64UbbX+XgjSxecMxs49w77l+WzRM5BPmdcI73r8mgc8wFwIYXg5w+cGD1eK7Q3uBOhjcW2P/D0rU+D5qVtSmSL46sty/dfpw236U92+6O4nKb0xAvmJDg92ECLNWeU4rXEUDJ7xFMWfmM8T3TfKnjGP9abzSs/Wu49pAWvHJ3yhPJ2yUEQ+79qoe0z3LQdjJWro+9GdlqhxyASZVLjrT3GxRnee2ncDO0J8P2ZFUhwng+kbQwT6YKSnfppPtx/vuKniStoXB9kpCEyJ1z4HEDor7viY1ZuI0VfxBFxKexGIPqj2OPPX47COauzOZTaAKlrPbuaX/s5mjooLhrwM4nJiWHKkkudWlQAZi+O8h8c4vbxquLU369+Kt7DSiMJKTRsjLsTUyQthnbQ42PhOXx/OBR4/cgU84Do2HFLrVBleU186HIv2lpQxxfq/PkdF5aG3w2eSz9f+e8I164zJ1EQcaOnr8K2S83eMUXOl164JZ5zNntxzwUWNbdp1+Rc68anflQA/oA3fe6jMiDbXbby7T3NA8qcPrNTyO3Vr9SPnv8J1gFkNfxqRrWmi179Y8xSOegH750fVU2JXN+VDnbJChLaz5/Xz/hJU/QZvkW73laGKkkw9aCKLZou9FcwglZXhFfOgnUZ2mz+GIUe1ud571yO52sUk+pUb6c2pvAP9l4aXBZRbOtvgnFSd9ZiXK+D6I0GWdDYMsNhYHfdz27cQeQqY98Q0VkNE3aZ7lgSEH/0FgPF3BPrC/55GzUI2fW1Xi5F0eDsHyTzhxcgHDofAI/gzeWvITEZbS9lY9m3wqD4umALtIn4w2Q8wWioa+jbKlVQtyIHMKpWWB4b/47D26bg2lDXdh1vwZniqcq/Muki7Dlsort60+3arCXhfjX1VtPNuuv+v7Ocf8p5LN/4fHuMQe5LfyXF0JbX5AWXBYc4CGuTgMweYwK0ei7ic9Lht/BLI2R7UFcW05h6DS7LL9kE+vVpt4at5oCTS+i+F/W379yJS5MlwwGC7JTqFe6R6/agXZ+l/qYsHGnSeg3NOzUTJ3MZVdDDZuN9vLkXqOZWOYutJ0UdVGI8lmLwnIC3q7gGor+x4zGgd9Z6AnR1b7s8s0H/LyuSy69M2hpSvST7/EzHmgLA+zrZBKWdRUOcE3jeX5iLGO2OegTRvEDHLsRaMhGDhoMZ2Ef+sKU8jdfFUb1IwyYJ+Nk5134Q0Au0YECMb8xG5xrs0Jg18W49aW+Fm2xMlhMnNGFJ/ne7KOJpr5WSlgdiZGAAgYy8YH0NzB5WNnSseU5ibYxi+56ProugIvhTWDj/Lu083olP8o7X0QEFRdPZ9haVyckkGtVD7koqDei3QUDSloQ/0qm95EtGUgwxGWCcmG5LVuPjSuFOPD+BYl8SXOkG9nFneGbyRLPjESUew5mTUlGRM40NUAlWldW5amgf2ayo9ECru6d1DDg5fbMoXwoqiKJMwzvkkM78DKmQ5AlsS5yqpV8pkCFJCTbf+pxltSgFwcLdGfVxT8szXiThUxqB+TKAU5LB3Jv5tc6CQwyPksi+drbPQE7KVFDOozfLr8mVcfEn16Y+V0EGpC8LV5GPjni1PpEivqoSwr4j6tL5hY1stIopNMENoyNscLBMsR4bPXZng5cobymO+mbrfPpgbwzCDPmlNNL7AIPnqZRl1Z14dGib99ONHgxbSfJ/EUG5CybekoJUf/xebguaUfaQ4rCpJDXTfSt9BK/HBml+ufUOUV7vnF3NPQiV2EU+3cH5WhSEstriPzX9pyYvREPlwgTCSol9q0VJ9CXEgNPobo5/mnTumTdGnmMiO52d3SPtJUgcIhIvF3ZyW3f1D6UkA9B4gzqxTOOIAQkH6DoXXI9MNiPeaU0GG6FP2Jmy9mniPu9B9hzxC0xeGwquWN4op2mTNwWPHoFgWust5U5oy9rzFykjnO+0iaAc4Hb1vEO51z8YLVQ9/oYsbkxPpqnf7U1vBmd3Fyw+yLyKkzNZJdOMGfr8jf1+bAQldtBYahf+mNmmcWPOQSjRh8waOgu6mcnTaUqkRdmpcT26zKl6rGIA3J0ni7raY8PNpzslmyVRz5+Omq4DR3nqZ8mfo24t0C+M9ee9Alllsi2ZdRL4X2wsmDqGcX1exoVLhZyQqyMd4W3+5GKJHPCjOx8rP7Z+vBWVXI3VW0nSR1vKvI1BzP4EVruUKFgxxpAVM6yZU4GgENDLtBukk3aFBuK7L8hDrVn2GCr+4KqpjoLkbUns/44q4WEg6o3qPsDuyBUsM6i8RHYFOFvjWKHExNjaaVdXGgJSF7mqnlSbYhJvgj3aVN5jVrOveNs/jTNZlhaYbSpG4P9PnmP4CdIt2lSwwZytRFmMYvRovic2a6l3Iuxqhv8vv0WY/ZZOfx51K42B18dsDjvM5f3uFUYm2VHa8hN0bESVewCswfP14WFc9QbhUIWwur49mxLosXHofYAIGSf72AeSg4aTl/xkC7BCuWGtnAW/3vKMA+29Eo4ltfl2NFV+oVwubbAb7krsAc12H/+OLUnH4Oq+DN2eY/5voXq4u/IMkAsRctj2j+2nbn+ri5Tm05PiMof+h2n/Clpnsv3XjetRNLk8BLO3ZVaOB+G58tRmuwxsggH1DLcjb15fKR2ZD6tLEJNVPRitLnXloaVMaf0j/YgRBwYCHz4BRC3XzyFtm4679MFytkGOJXkUaOKOeawk3VLS1rr09qERRFB9kcVT8JuP/hN4Krglu9BLChvXQAk1Vt1rBohMQoFSP3KOkdz9/R13rcfdSxp0JPE2urGlQhbmKlfd+oP1bd3JvIKW5oH63kuj666B272lANz6ij5w9OTTiZYth53InYBpGDPRPXxaW8+Lyuevrgm3YSHUOX1kTBjIYDJfNO1nNfA7EF2OkQ+ezcEHUEaKWLn8nO3JMZTQdTE0mBDzVa8JhiST+OoHWnNk+grv6ZwieXvmDjz6FJGVE39GN6O5RdVDBSzP3iYU3bm5xymf+g3ka+/h6GhYhaFBffZjgztCiMg3GCPfO54qSFIRq7Xn/QEFJWM9DA5T4PeY5Mvg9NixBmGGM16QImhB2kEMpM0t3cvb2eiUeYoIVZf4NyKeWDrxODg0SPLIZh/MJfkhEvTRC5RcONIRejf5heVaJROa8AnTyhZIDUc6WtBjhWrYHcTZ9Owol0/qbAwk6G1WvcPslNDuwkkgMn8NE40vjXaAN72Cn6XTdZoDSdeC4lSR52XK+/9bCqtJUN0PRezg49qc/kNDuy3WEa8wXDOjf8pn1klWY2WCJ3/Z4jSJirsaTY8A2buwA9JC2HG/fQMwJJY5jjfq9qjctmxAlqbdfECazI9ImSBTau+1z6I8XDBN1pBWBQR3HJh2Jr5pOKaFd5tpLSZRKSE/IyuqgChoX75jijD3sZHtnid/bWf/dpb5cwAA+njZtgWdMfQ08tGgtFB6H8z0PjAxhrqnYfXzufzUhrogYk2Gtww4nXjLg2Lm9ZwlgzEh1dIAnhf+U2+yQ16Ot3quumOAet4P+2eA7B6pOYumtQ0de1U0nnGLHsSaO26N5C/9JhAW8U3EnajnJU3EbNgAd1prqMlC9bA3qdITAYwGOpdvYnL2hDZ3/kfR2rgJKu+g8i44hX6jYqn87SB6Sgxqip3tpLu67XVC977QbjYrb1C3jEFBkcIeJ6l7f0xHaiMYYnAqCN8pxfxaK8qvQIQOUZs04P6qhwqw3xeZblPv0cvLeMznp/Pnu26DiB7euWQIz1qsC9oBrc9D5ONN/9VEedkipzCJ3IOWcCJxuDbs/tuGjksh2j50GoPCoFqg9jxCU6gYu4p4C9r51cyNqSEF0AD9UDBZ8nrjA2g2cwCgp0PRP8IBos4xUyeVsKaWjoknKlq01qaUE+klyQGGHDBjOnFKUSyjf5kCKqKoNS/sPD9lbF4ETKa6RrdkvELYa2E3ZLJcs1SJ+zGEwkjRT84YkXbSYKvoBrynIx2t9DmXW3mtKime0wXEZBlEfAM34focOKULzMNzh3lE6GgoIhcUdOHmorzB/IaS4c+th//jBaiUeRAKh9ohlquicfrPKrKx9fToq94HI3SnTHnBWwC+UD2c3nqF10PVa/Df/b0GulWoXKiX0bMkkWgqK0RFE/IIu2vQbfA/DoUz3huixkAHdjqxmxG3izM4elsIxtOERZna69EOjmFKP9rxNfmnQRMRwmZ8it9Vu32yF59CyJKFATSlh743/d7zsNB36rbT61YIRkm2j2VNnMbzS3yhqbWhYbTtHaJOu38WTsmlaO59hL/CS29ize5/EuE+agAntwtg58dMWGNMf3NmPzYaEVUXmHLkMShlYEb/GD1uAyKfbm1fg3e2wHo7a2wCq2SCnOXq/QIvt8Tyyc82lGMsUks+mO8TQYez/xs/+LAmD/ynz6RAwBXf0OsNGMb3iOQEBsENVXHwZTvJH1IgiaM4y7NamhEN29ppObLTzqpgyWWUjHs76n3zW3UkXyVhLKV/ZXE09oS2sIJYEtvid4+9A4hZnGPaHlZOrgH9HSgB7zz7BYMeZVdQDYRjzB2fLiF0fcJv4d+1cXBDVM7te5iyQp2ihmgIDPEPvKjrZd35/uKN7yYUBEIFXyE8emwqnkSocCSjctcuG0++dAmV/ojiWooEF41nnuL71KmRXzs1raypUhcdqpZNClI89umW+pb/FPivnazVy8Q8P54pMSCYwKzdZNmVQ6cJhfJte7yBIrDBe93cC8pZGFx+3jUVlQg1C54+kjAkJLRsft4t58Ol7cV5atlVRDCQyMa2Rsd8Zc+sgeJ6I9I7riiZ7Y9DC0IWV8kDICbL9PyPhuusExQbgaP9nFEXud++NzLDht0dqRGXEcRCBtVCn0AZe6BRGUzQmB316ioUzIEu6I9/g49V475C4x6dvs9JwcWrnKw3TJyLXe9CjCJpeqJw+rwdSiOhk9c4eCrAeJ/4OPXpFxYyeRh8BjFXKW4kMjvg2z3Pvkgr7iL7zg304XUHRWXL2K5CKfluE3+1FtnWfby/sw/kEEcZXzyYhFwX99d+F5PX4hylT8nBFEpU3m86aNd0EC/TYmbk/ArzbfkQ9UjwiSuhCMeAF7iOWwVu6p4NiM+mgm8bx5KzI1csGMGCXRm/FecQiR+1YN4dHU7d+SG62MYabw8QM8NOey/OyMbf6qn6IKDvHkSkw+C2fY8BxYAF325C6tGO8RF4DUcOetFyINQJ3mjRAushbTWhWvH2kpzQMtdzOQpL3xuSQiRvDdrnR9z9TTi1VZ6nV/gfxvfkth4jDAdDhfHQixfK8EbQNLFcn0cC3bM7kXRr+t0YvvXpUY/wepEgz5OzsW+Xoy9Hf77lc7YfXSPw4FYmiRiH0NzTYNqJWDthDsieBptcnmxThczi4bvT10IxNR4q6aDa5ebNOwT+k5Tq6mXmBb5MWv2j4gKQ4WzCryUON0qnrOj+q5qQ07a8jJl59H2r8bJMCXckG2RdL4oIPmmo//9xN1lwhWU5blNnzNX06kq9J8QoMlX16GSgYraxI5V7Dzeq10NMWM7tr49s4obxLQ3sbVHsQzhtVIFosOHBaKr+7cIqGrnHBvTKTcKhBGjZ0Ec/DTJSao+A5oXDKlrp74QL6creX7Y0ZfblLXH83QEAa8dt4VcqpxQhGMANdmLrXsVMq8TDwQdt++u1DOWrmLAp5dHZrJMMQwp7oOdVU9UhTOD2DjGN18meCeu+mfVfIy7aWAZgfsvesXIDVf8wLhIDCk+GmwO1pWClbufHodvtEIktb3dsmH81wgjWQoHbKaLXb+aJKIijgWsKYmZdf/TvdDWqyazmW4NK83XC5O8VWBA0rrN9Y26XKwpObqtm36x5kwllh27IGohjv3zBVY74JALnv2fQc8gO3ntAV2BfpkH35LpDp2Hzgev5xSz7pYLnS/2BxshjI0AjBe9AjegYEniipyHqyW0DVx81hpQNlTUEyN1/q9IkGiMdJPwsGcPvbpiMxSwFFlPrXpN4DgzSm2mk7xRcJwTPmMYfFU3CPppo/5GbqbVJWjXfmeIFA8bdNwBlL+CsCX7v57UCHbYrbYVobHftYWPkawQfnNh1TvgDAx0bo2u+IXslgm9fhWT61oElBiiG9TrGPIqD8JgiMgLjRozc5P8ubW0ZKQqZbmvtpDyvBujqPUu3PFejJ75c3AnziAEoe/qOyTHcn6OYZQBXt+BJpgEAcev7UBfXMhlEoMFgHbDNE5OHVntmRMdmG90QluzCUsKyTXAZhnDhOVglbkjDy0bCZnpxJj/SwOYvmCuB2Ql0qkIIwYaMVpbt04IQbBjHizwkunVx0nHGJhr1hOR8/M0GILsE22ByT/K+LHvgr0FRZiRybAHv4B46rDAAAA==" },
    { url: "https://www.youtube.com/watch?v=JAGBZyBtP8A", title: "Fenix E08R UE проти E06R PRO", img: "data:image/webp;base64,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" },
    { url: "https://www.youtube.com/watch?v=MiVdUR-qCIE", title: "Deye 6K → Deye 8K: тест шуму", img: "data:image/webp;base64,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" },
  ];

  const ICONS = {
    cog: "M12 15.5A3.5 3.5 0 0 1 8.5 12 3.5 3.5 0 0 1 12 8.5a3.5 3.5 0 0 1 3.5 3.5 3.5 3.5 0 0 1-3.5 3.5m7.43-2.53c.04-.32.07-.64.07-.97s-.03-.66-.07-1l2.11-1.63c.19-.15.24-.42.12-.64l-2-3.46c-.12-.22-.39-.31-.61-.22l-2.49 1c-.52-.39-1.06-.73-1.69-.98l-.37-2.65A.506.506 0 0 0 14 2h-4c-.25 0-.46.18-.5.42l-.37 2.65c-.63.25-1.17.59-1.69.98l-2.49-1c-.22-.09-.49 0-.61.22l-2 3.46c-.13.22-.07.49.12.64L4.57 11c-.04.34-.07.67-.07 1s.03.65.07.97l-2.11 1.66c-.19.15-.25.42-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1.01c.52.4 1.06.74 1.69.99l.37 2.65c.04.24.25.42.5.42h4c.25 0 .46-.18.5-.42l.37-2.65c.63-.26 1.17-.59 1.69-.99l2.49 1.01c.22.08.49 0 .61-.22l2-3.46c.12-.22.07-.49-.12-.64z",
    heart: "M12.1 18.55l-.1.1-.11-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04 1 3.57 2.36h1.86C13.46 6 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05M16.5 3c-1.74 0-3.41.81-4.5 2.08C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.41 2 8.5c0 3.77 3.4 6.86 8.55 11.53L12 21.35l1.45-1.32C18.6 15.36 22 12.27 22 8.5 22 5.41 19.58 3 16.5 3",
    close: "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
    copy: "M19 21H8V7h11m0-2H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2m-3-4H4a2 2 0 0 0-2 2v14h2V3h12z",
    check: "M21 7 9 19l-5.5-5.5 1.41-1.41L9 16.17 19.59 5.59z",
    alert: "M13 14h-2V9h2m0 9h-2v-2h2M1 21h22L12 2z",
    eye: "M12 9a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3m0 8a5 5 0 0 1-5-5 5 5 0 0 1 5-5 5 5 0 0 1 5 5 5 5 0 0 1-5 5m0-12.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5",
    eyeOff: "M11.83 9 15 12.16V12a3 3 0 0 0-3-3zm-4.3.8 1.55 1.55c-.05.21-.08.42-.08.65a3 3 0 0 0 3 3c.22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53a5 5 0 0 1-5-5c0-.79.2-1.53.53-2.2M2 4.27l2.28 2.28.45.45C3.08 8.3 1.78 10 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.43.42L19.73 22 21 20.73 3.27 3M12 7a5 5 0 0 1 5 5c0 .64-.13 1.26-.36 1.82l2.93 2.93c1.5-1.25 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-4 .7l2.17 2.15C10.74 7.13 11.35 7 12 7",
    auto: "M7.5 5.6 5 7l1.4-2.5L5 2l2.5 1.4L10 2 8.6 4.5 10 7zm12 9.8L22 14l-1.4 2.5L22 19l-2.5-1.4L17 19l1.4-2.5L17 14zM22 2l-1.4 2.5L22 7l-2.5-1.4L17 7l1.4-2.5L17 2l2.5 1.4zm-8.66 10.78 2.44-2.44-2.12-2.12-2.44 2.44zm1.03-5.49 2.34 2.34c.39.37.39 1.02 0 1.41L5.04 22.71c-.39.39-1.04.39-1.41 0l-2.34-2.34c-.39-.37-.39-1.02 0-1.41L12.96 7.29c.39-.39 1.04-.39 1.41 0",
    chevron: "M7.41 8.58 12 13.17l4.59-4.59L18 10l-6 6-6-6z",
    fold: "M16.59 5.41 15.17 4 12 7.17 8.83 4 7.41 5.41 12 10zM7.41 18.59 8.83 20 12 16.83 15.17 20l1.42-1.41L12 14z",
    unfold: "M12 18.17 8.83 15l-1.41 1.41L12 21l4.59-4.59L15.17 15zm0-12.34L15.17 9l1.41-1.41L12 3 7.41 7.59 8.83 9z",
    youtube: "M10 15l5.19-3L10 9zm11.56-7.83c.13.47.22 1.1.28 1.9.07.8.1 1.49.1 2.09L22 12c0 2.19-.16 3.8-.44 4.83-.25.9-.83 1.48-1.73 1.73-.47.13-1.33.22-2.65.28-1.3.07-2.49.1-3.59.1L12 19c-4.19 0-6.8-.16-7.83-.44-.9-.25-1.48-.83-1.73-1.73-.13-.47-.22-1.1-.28-1.9-.07-.8-.1-1.49-.1-2.09L2 12c0-2.19.16-3.8.44-4.83.25-.9.83-1.48 1.73-1.73.47-.13 1.33-.22 2.65-.28 1.3-.07 2.49-.1 3.59-.1L12 5c4.19 0 6.8.16 7.83.44.9.25 1.48.83 1.73 1.73",
  };
  const icon = (name, cls = "") =>
    `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ICONS[name]}"/></svg>`;

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = (hours) => `${(hours / 24) * 100}%`;

  function dayOffset(year, month, day, offset) {
    return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + offset))
      .toISOString().slice(0, 10);
  }

  function kyivTime() {
    const parts = KYIV_CLOCK.formatToParts(new Date());
    const { year, month, day, hour, minute } =
      Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return {
      date: `${year}-${month}-${day}`,
      yesterday: dayOffset(year, month, day, -1),
      tomorrow: dayOffset(year, month, day, 1),
      text: `${hour}:${minute}`,
      minutes: Number(hour) * 60 + Number(minute),
    };
  }

  function formatSlot(slot) {
    return `${String(Math.floor(slot / 2)).padStart(2, "0")}:${slot % 2 ? "30" : "00"}`;
  }

  function formatDuration(minutes) {
    const total = Math.max(0, Math.round(minutes));
    const hours = Math.floor(total / 60);
    const rest = total % 60;
    if (!hours) return `${Math.max(1, rest)} хв`;
    return rest ? `${hours} год ${rest} хв` : `${hours} год`;
  }

  function parseBoundary(text) {
    if (text === "24:00") return SLOTS_PER_DAY;
    if (typeof text !== "string" || !/^(?:[01]\d|2[0-3]):(?:00|30)$/.test(text)) return NaN;
    const [hour, minute] = text.split(":").map(Number);
    return hour * 2 + minute / MINUTES_PER_SLOT;
  }

  function paintPeriods(slots, periods, kind) {
    if (!Array.isArray(periods)) return false;
    for (const period of periods) {
      const start = parseBoundary(period?.start);
      const end = parseBoundary(period?.end);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end) return false;
      slots.fill(kind, start, end);
    }
    return true;
  }

  function missingDay(note) {
    return { slots: Array(SLOTS_PER_DAY).fill("missing"), note, published: false };
  }

  function readDay(entityId, entity, date) {
    if (!entityId) return missingDay("Оберіть датчик графіка");
    if (!entity) return missingDay("Сутність недоступна");

    const attrs = entity.attributes ?? {};
    const status = attrs.schedule_status;
    if (status && status !== "published") {
      return missingDay(SCHEDULE_NOTES[status] ?? "Графік недоступний");
    }
    if (entity.state === "unknown" || entity.state === "unavailable" || !attrs.date) {
      return missingDay("Графік недоступний");
    }
    if (attrs.date !== date) {
      return missingDay(attrs.date < date ? "Графік застарів" : "Графік ще не опубліковано");
    }

    // Older versions exposed only periods, before possible outages were added.
    const classified = "planned_periods" in attrs || "possible_periods" in attrs;
    const planned = classified ? attrs.planned_periods : attrs.periods;
    const possible = attrs.possible_periods ?? (attrs.possible_hours?.length ? null : []);
    const slots = Array(SLOTS_PER_DAY).fill("live");
    if (!paintPeriods(slots, possible, "possible") || !paintPeriods(slots, planned, "planned")) {
      return missingDay("Некоректний графік");
    }
    return { slots, note: "", published: true };
  }

  function daySegments(day) {
    const segments = [];
    for (let start = 0; start < day.slots.length;) {
      const kind = day.slots[start];
      let end = start + 1;
      while (end < day.slots.length && day.slots[end] === kind) end++;
      segments.push({ a: start / 2, b: end / 2, kind });
      start = end;
    }
    return segments;
  }

  // Possible outages join the neighbouring light pill; they join an outage pill
  // only when no light touches them on either side.
  function pillGroups(segments) {
    const side = segments.map((segment, index) => {
      if (segment.kind === "planned") return "outage";
      if (segment.kind !== "possible") return "light";
      const touchesLight = [segments[index - 1], segments[index + 1]]
        .some((next) => next && next.kind === "live");
      return touchesLight ? "light" : "outage";
    });
    const groups = [];
    segments.forEach((segment, index) => {
      const last = groups[groups.length - 1];
      if (last && last.side === side[index]) {
        last.b = segment.b;
        last.items.push(segment);
      } else {
        groups.push({ side: side[index], a: segment.a, b: segment.b, items: [segment] });
      }
    });
    return groups;
  }

  function plannedSummary(today, tomorrow, minutes) {
    const slots = [...today.slots, ...tomorrow.slots];
    const current = Math.floor(minutes / MINUTES_PER_SLOT);
    const first = slots.indexOf("planned", current);
    if (first < 0) {
      if (!today.published && !tomorrow.published) return { label: "Графік ще не опубліковано", time: "", countdown: "" };
      const coverage = today.published && tomorrow.published
        ? "У графіку"
        : today.published ? "Сьогодні" : "Завтра";
      const more = today.published ? " більше" : "";
      return { label: `${coverage} планових відключень${more} немає`, time: "", countdown: "" };
    }

    let start = first;
    let end = first + 1;
    while (start > 0 && slots[start - 1] === "planned") start--;
    while (end < slots.length && slots[end] === "planned") end++;

    if (first === current) {
      const endTime = end > SLOTS_PER_DAY ? `${formatSlot(end - SLOTS_PER_DAY)} завтра` : formatSlot(end);
      return {
        label: "Планове відключення зараз",
        time: `${formatSlot(start)}–${endTime}`,
        countdown: `до кінця ${formatDuration(end * MINUTES_PER_SLOT - minutes)}`,
      };
    }
    const countdown = `через ${formatDuration(start * MINUTES_PER_SLOT - minutes)}`;
    if (start >= SLOTS_PER_DAY) {
      return {
        label: today.published ? "Наступне планове · завтра" : "Планове відключення · завтра",
        time: `${formatSlot(start - SLOTS_PER_DAY)}–${formatSlot(end - SLOTS_PER_DAY)}`,
        countdown,
      };
    }
    const endTime = end > SLOTS_PER_DAY ? `${formatSlot(end - SLOTS_PER_DAY)} завтра` : formatSlot(end);
    return { label: "Наступне планове", time: `${formatSlot(start)}–${endTime}`, countdown };
  }

  function describeDay(label, day) {
    if (day.note) return `${label}. ${day.note}.`;
    const periods = daySegments(day)
      .filter(({ kind }) => kind !== "live")
      .map(({ a, b, kind }) => `${SLOT_LABELS[kind]} ${formatSlot(a * 2)}–${formatSlot(b * 2)}`);
    return `${label}. ${periods.join(". ") || "За графіком без відключень"}.`;
  }

  function readStoredView() {
    try {
      return JSON.parse(localStorage.getItem(USER_DATA_KEY) || "null");
    } catch (error) {
      return null;
    }
  }

  function cleanView(raw) {
    const view = { ...VIEW_DEFAULTS };
    if (raw && typeof raw === "object") {
      for (const [key, options] of Object.entries(VIEW_OPTIONS)) {
        if (options.includes(raw[key])) view[key] = raw[key];
      }
      if (typeof raw.place === "string") view.place = raw.place;
      if (Number.isFinite(raw.saved_at)) view.saved_at = raw.saved_at;
    }
    return view;
  }


  // ---------------------------------------------------------------------------
  // Places: every service of Alerts Energy Outages is a device with a pair of
  // schedule sensors (today and tomorrow). The card can switch between them.
  // ---------------------------------------------------------------------------
  function scheduleSensors(hass) {
    const registry = hass?.entities ?? {};
    const states = hass?.states ?? {};
    const label = (id) => `${id} ${states[id]?.attributes?.friendly_name ?? ""}`;
    const todayDate = kyivTime().date;
    const isTomorrow = (id) => /tomorrow|zavtra|завтра/i.test(label(id)) ||
      String(states[id]?.attributes?.date ?? "") > todayDate;
    // Only the schedule sensors: they carry periods, or are named as a schedule
    // (the tomorrow sensor can be unavailable and then has no attributes).
    const isSchedule = (id) => {
      const attrs = states[id]?.attributes ?? {};
      if ("planned_periods" in attrs || "possible_periods" in attrs || "periods" in attrs) return true;
      return /schedule|grafik|графік/i.test(label(id));
    };
    const candidates = Object.keys(registry)
      .filter((id) => id.startsWith("sensor.") && registry[id]?.platform === "alerts_energy_outages" && isSchedule(id))
      .sort();
    return { registry, candidates, isTomorrow };
  }

  // Sources: «Alerts Energy Outages» (two sensors per place, periods) and
  // «Svitlo.live» (one sensor per place with 48 half-hours for today and tomorrow).
  const SOURCES = { alerts: "Alerts Energy", svitlo: "Svitlo.live", yasno: "Yasno", dtek: "DTEK Monitor" };
  const sourceOf = (config) => ["svitlo", "yasno", "dtek"].includes(config?.source) ? config.source : "alerts";
  const SOURCE_BUTTONS = { alerts: "Alerts", svitlo: "Svitlo.live", yasno: "Yasno", dtek: "DTEK" };
  const ANCHOR_LABEL = { svitlo: "Сенсор Svitlo.live (Electricity)", yasno: "Сенсор Yasno (Electricity)",
    dtek: "Календар DTEK Monitor (Графік відключень)" };

  // ---- DTEK Monitor: one device per address; the day comes from its calendars
  // («Графік відключень» and «Графік можливих відключень»), the anchor is the first one.
  function dtekCalendars(hass) {
    const registry = hass?.entities ?? {};
    const states = hass?.states ?? {};
    const isAnchor = (id) => id.startsWith("calendar.") && id.endsWith("_outage_schedule") && !id.endsWith("_possible_outage_schedule");
    const own = Object.keys(registry).filter((id) => registry[id]?.platform === "dtek_monitor" && isAnchor(id));
    const list = own.length ? own : Object.keys(states).filter((id) => isAnchor(id) &&
      String(states[id]?.attributes?.provider_id ?? "").startsWith("dtek"));
    return list.sort();
  }

  const DTEK_PARTS = { probable: ["calendar", "_possible_outage_schedule"], lastKnown: ["calendar", "_last_known_schedule"],
    statusToday: ["sensor", "_schedule_status"], statusTomorrow: ["sensor", "_schedule_tomorrow_status"],
    outage: ["sensor", "_outage_status"], notice: ["sensor", "_provider_notice"], group: ["sensor", "_primary_schedule_group"],
    updated: ["sensor", "_schedule_changed"] };
  const DTEK_REGIONS = { dtek_kem: "Київ", dtek_krem: "Київщина", dtek_oem: "Одещина", dtek_dnem: "Дніпропетровщина", dtek_dem: "Донеччина" };
  const dtekRegion = (hass, id) => {
    const provider = hass?.states?.[id]?.attributes?.provider_id || String(id ?? "").match(/^calendar\.(dtek_[a-z]+)_/)?.[1];
    return DTEK_REGIONS[provider] ?? "";
  };
  const dtekQueue = (hass, place) => String(hass?.states?.[place.group]?.state ?? "").match(/(\d+\.\d+)/)?.[1] ?? "";
  const dtekEmergency = (hass, place) => hass?.states?.[place.outage]?.state === "emergency" ||
    ["emergency", "mixed"].includes(hass?.states?.[place.notice]?.state);

  function dtekDay(status, cache, date, emergency) {
    if (!cache) return missingDay("Завантаження графіка…");
    if (cache.error) return missingDay("Не вдалося завантажити графік");
    const slots = Array(SLOTS_PER_DAY).fill("live");
    let planned = paintEvents(slots, cache.planned, date, "planned");
    if (!planned && emergency) planned = paintEvents(slots, cache.lastKnown, date, "planned");
    const possible = paintEvents(slots, cache.probable, date, "possible", "live");
    const known = ["current", "partial", "forecast"].includes(status);
    if (!planned && !possible && !known) {
      const day = missingDay(["missing", "unpublished"].includes(status) ? "Графік ще не опубліковано" : "Немає даних");
      return emergency ? { ...day, note: "Аварійні відключення · графіка немає", emergency: true } : day;
    }
    return { slots, note: "", published: true, ...(emergency ? { emergency: true } : {}) };
  }

  // ---- Yasno: one "Electricity" sensor per place; the day comes from two calendars
  // (planned = definite outages, probable = possible ones) and two status sensors.
  function yasnoSensors(hass) {
    const registry = hass?.entities ?? {};
    const states = hass?.states ?? {};
    const isElectricity = (id) => id.startsWith("sensor.") && id.endsWith("_electricity") &&
      Array.isArray(states[id]?.attributes?.options) && states[id].attributes.options.includes("outage");
    const own = Object.keys(registry).filter((id) => registry[id]?.platform === "yasno_outages" && isElectricity(id));
    const list = own.length ? own : Object.keys(states).filter((id) => isElectricity(id) &&
      states[id.replace(/^sensor\./, "calendar.").replace(/_electricity$/, "_planned_outages")]);
    return list.sort();
  }

  const YASNO_PARTS = { planned: ["calendar", "_planned_outages"], probable: ["calendar", "_probable_outages"],
    statusToday: ["sensor", "_status_today"], statusTomorrow: ["sensor", "_status_tomorrow"], updated: ["sensor", "_schedule_updated_on"] };

  function kyivParts(date) {
    const parts = Object.fromEntries(KYIV_CLOCK.formatToParts(date).map(({ type, value }) => [type, value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
  }

  // Calendar events → slots of one Kyiv day. All-day events (Yasno status events) are skipped.
  function paintEvents(slots, events, date, kind, onlyOver = null) {
    let any = false;
    for (const event of events ?? []) {
      const startRaw = typeof event?.start === "string" ? event.start : event?.start?.dateTime;
      const endRaw = typeof event?.end === "string" ? event.end : event?.end?.dateTime;
      if (!startRaw || !endRaw || !/T/.test(startRaw)) continue;
      const start = kyivParts(new Date(startRaw));
      const end = kyivParts(new Date(endRaw));
      if (start.date > date || end.date < date) continue;
      const from = start.date < date ? 0 : start.minutes;
      const to = end.date > date ? MINUTES_PER_DAY : end.minutes;
      for (let slot = Math.floor(from / MINUTES_PER_SLOT); slot < Math.ceil(to / MINUTES_PER_SLOT) && slot < SLOTS_PER_DAY; slot++) {
        if (onlyOver && slots[slot] !== onlyOver) continue;
        slots[slot] = kind;
        any = true;
      }
    }
    return any;
  }

  function yasnoDay(status, cache, date) {
    if (!cache) return missingDay("Завантаження графіка…");
    if (cache.error) return missingDay("Не вдалося завантажити графік");
    const slots = Array(SLOTS_PER_DAY).fill("live");
    const planned = paintEvents(slots, cache.planned, date, "planned");
    if (status === "no_outages") return { slots: Array(SLOTS_PER_DAY).fill("live"), note: "", published: true };
    if (status === "emergency_shutdowns") {
      return planned ? { slots, note: "", published: true, emergency: true }
        : { ...missingDay("Аварійні відключення · графіка немає"), emergency: true };
    }
    if (status === "schedule_applies" || planned) return { slots, note: "", published: true };
    // No schedule yet: probable outages, if any, as «possible».
    if (paintEvents(slots, cache.probable, date, "possible", "live")) {
      return { slots, note: "Графік ще не опубліковано", published: true, probableOnly: true };
    }
    return missingDay(status === "waiting_for_schedule" ? "Графік ще не опубліковано" : "Немає даних");
  }

  function yasnoPlaceName(name) {
    return String(name ?? "").replace(/^yasno\s*/i, "").replace(/[\s·,]*(?:черга\s*)?\d+(?:\.\d+)?\s*$/iu, "").trim();
  }
  const yasnoQueue = (name) => String(name ?? "").match(/(\d+\.\d+|\d+)\s*(?:electricity)?\s*$/i)?.[1] ?? "";

  function svitloSensors(hass) {
    const registry = hass?.entities ?? {};
    const states = hass?.states ?? {};
    const hasHalves = (id) => Array.isArray(states[id]?.attributes?.today_48half);
    const own = Object.keys(registry)
      .filter((id) => id.startsWith("sensor.") && registry[id]?.platform === "svitlo_live" && hasHalves(id));
    const list = own.length ? own : Object.keys(states).filter((id) => id.startsWith("sensor.") && hasHalves(id));
    return list.sort();
  }

  // Svitlo.live marks each half-hour on / off / unknown; «unknown» is a possible outage.
  const HALF_KINDS = { on: "live", off: "planned", unknown: "possible" };
  function halfDay(values, emptyNote) {
    if (!Array.isArray(values) || values.length !== SLOTS_PER_DAY) return missingDay(emptyNote);
    const slots = values.map((value) => HALF_KINDS[String(value).toLowerCase()] ?? "possible");
    if (slots.every((slot) => slot === "possible")) return missingDay("Немає даних");
    return { slots, note: "", published: true };
  }

  const REGIONS = [
    ["kyivsk", "Київська обл."], ["kyiv", "Київ"], ["vinnyts", "Вінницька обл."], ["volyn", "Волинська обл."],
    ["dnipropetr", "Дніпропетровська обл."], ["dnipro", "Дніпро"], ["donets", "Донецька обл."],
    ["zhytomyr", "Житомирська обл."], ["zakarpat", "Закарпатська обл."], ["zaporiz", "Запорізька обл."],
    ["ivano", "Івано-Франківська обл."], ["kirovohrad", "Кіровоградська обл."], ["kropyvnyts", "Кіровоградська обл."],
    ["luhan", "Луганська обл."], ["lvivsk", "Львівська обл."], ["lviv", "Львів"], ["mikolai", "Миколаївська обл."],
    ["mykolai", "Миколаївська обл."], ["odesk", "Одеська обл."], ["odes", "Одеса"], ["poltav", "Полтавська обл."],
    ["rivne", "Рівненська обл."], ["rivnens", "Рівненська обл."], ["sums", "Сумська обл."], ["ternopil", "Тернопільська обл."],
    ["kharkivsk", "Харківська обл."], ["kharkiv", "Харків"], ["kherson", "Херсонська обл."],
    ["khmelnyts", "Хмельницька обл."], ["cherkas", "Черкаська обл."], ["chernivts", "Чернівецька обл."],
    ["chernivets", "Чернівецька обл."], ["chernihiv", "Чернігівська обл."],
  ];
  function regionLabel(slug) {
    const text = String(slug ?? "").toLowerCase();
    if (!text) return "";
    return REGIONS.find(([key]) => text.startsWith(key))?.[1] ?? text;
  }

  // ---- «РДН · ТЕХНіКА» (optional): shared outage sources, contract v1.
  // Nothing here runs unless the card config links a place to a profile or the
  // editor is open; without the integration the card works exactly as before.
  const RDN_DOMAIN = "rdn_tehnika";
  const ADAPTERS = { alerts: "alerts_energy_outages", svitlo: "svitlo_live", yasno: "yasno_outages", dtek: "dtek_monitor" };
  const sourceOfAdapter = (adapter) => Object.keys(ADAPTERS).find((key) => ADAPTERS[key] === adapter) ?? "";
  // Profile role → field of a card place.
  const RDN_ROLES = {
    alerts: { today: "today", tomorrow: "tomorrow", data_status: "status", schedule_change: "event" },
    svitlo: { electricity: "today", emergency: "emergency" },
    yasno: { planned_calendar: "planned", probable_calendar: "probable", status_today: "statusToday", status_tomorrow: "statusTomorrow", updated: "updated" },
    dtek: { planned_calendar: "today", possible_calendar: "probable", last_known_calendar: "lastKnown", status_today: "statusToday",
      status_tomorrow: "statusTomorrow", outage_status: "outage", notice: "notice", group: "group", updated: "updated" },
  };
  const RDN_REQUIRED = { alerts: ["today"], svitlo: ["electricity"], yasno: ["planned_calendar", "status_today"], dtek: ["planned_calendar", "status_today"] };
  const ROLE_INFO = {
    today: ["Графік на сьогодні", "sensor"], tomorrow: ["Графік на завтра", "sensor"], data_status: ["Статус даних (ГАВ)", "sensor"],
    schedule_change: ["Подія зміни графіка", "event"], electricity: ["Сенсор Electricity", "sensor"], emergency: ["Аварійні відключення", "binary_sensor"],
    planned_calendar: ["Календар планових", "calendar"], probable_calendar: ["Календар ймовірних", "calendar"],
    possible_calendar: ["Календар можливих", "calendar"], last_known_calendar: ["Останній відомий графік", "calendar"],
    status_today: ["Статус на сьогодні", "sensor"], status_tomorrow: ["Статус на завтра", "sensor"], outage_status: ["Стан відключення", "sensor"],
    notice: ["Оголошення оператора", "sensor"], group: ["Група графіка", "sensor"], updated: ["Оновлення графіка", "sensor"],
  };
  const QUALITY_LABEL = { partial: "частково", forecast: "прогноз", probable_only: "ймовірні" };
  const RDN_REASONS = { unavailable: "Інтеграція недоступна", missing_entity: "Сенсор не знайдено", calendar_read: "Не вдалося прочитати календар",
    stale: "Графік застарів", invalid: "Некоректні дані графіка", empty: "Немає даних", unpublished: "Графік ще не опубліковано",
    loading: "Завантаження графіка…", dst_unverified_grid: "Перехід часу: дані не перевірено" };

  const rdnIdCache = new WeakMap();
  function rdnEntityIds(hass) {
    const registry = hass?.entities;
    if (registry && typeof registry === "object") {
      if (!rdnIdCache.has(registry)) rdnIdCache.set(registry, Object.keys(registry).filter((id) => registry[id]?.platform === RDN_DOMAIN));
      const ids = rdnIdCache.get(registry);
      if (ids.length) return ids;
    }
    const states = hass?.states;
    if (!states) return [];
    if (!rdnIdCache.has(states)) rdnIdCache.set(states, Object.keys(states).filter((id) => states[id]?.attributes?.integration === RDN_DOMAIN));
    return rdnIdCache.get(states);
  }
  function rdnProfiles(hass) {
    const states = hass?.states ?? {};
    return rdnEntityIds(hass).map((id) => states[id]).filter((st) => st?.attributes?.integration === RDN_DOMAIN &&
      st.attributes.source_kind === "tehnika_outage_source" && st.attributes.schema_version === 1 && st.attributes.source_id);
  }
  const rdnProfile = (hass, id) => rdnProfiles(hass).find((st) => st.attributes.source_id === id) ?? null;
  function rdnRegistry(hass) {
    const states = hass?.states ?? {};
    const ids = rdnEntityIds(hass);
    const registry = ids.map((id) => states[id]).find((st) => st?.attributes?.source_kind === "tehnika_outage_registry" &&
      st.attributes.integration === RDN_DOMAIN);
    const services = hass?.services?.[RDN_DOMAIN] ?? null;
    const versions = Array.isArray(registry?.attributes?.protocol_versions) ? registry.attributes.protocol_versions : [];
    return {
      installed: Boolean(registry || services || ids.length),
      ok: versions.includes(1) && Boolean(services?.upsert_outage_source && services?.delete_outage_source),
      // A restart: the registry or a profile is briefly unavailable (not a leftover «restored» entity).
      loading: ids.length > 0 && (!registry || registry.state === "unavailable" ||
        ids.some((id) => states[id]?.state === "unavailable" && !states[id]?.attributes?.restored)),
    };
  }

  // Last known bindings of each linked profile: used only to keep showing a place
  // (with a warning) when its profile disappears.
  const RDN_CACHE_KEY = "grafik-tehnik:rdn";
  function rdnCacheAll() {
    try {
      const all = JSON.parse(localStorage.getItem(RDN_CACHE_KEY) || "{}");
      return all && typeof all === "object" ? all : {};
    } catch (error) {
      return {};
    }
  }
  function rdnCacheStore(id, value) {
    try {
      const all = rdnCacheAll();
      if (JSON.stringify(all[id]) === JSON.stringify(value)) return;
      all[id] = value;
      localStorage.setItem(RDN_CACHE_KEY, JSON.stringify(all));
    } catch (error) {
      // Storage can be unavailable in private browsing.
    }
  }

  // UUID v4 from getRandomValues: randomUUID is missing outside https (http://homeassistant.local).
  function uuid4() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function placeFromRoles(source, anchor, entities) {
    const place = { today: anchor || "", tomorrow: source === "alerts" ? "" : anchor || "", source, status: "", event: "" };
    for (const [role, field] of Object.entries(RDN_ROLES[source] ?? {})) {
      if (entities?.[role]) place[field] = entities[role];
    }
    if (source === "dtek") place.planned = place.today;
    return place;
  }
  function rolesFromPlace(source, place) {
    const roles = {};
    for (const [role, field] of Object.entries(RDN_ROLES[source] ?? {})) {
      if (place?.[field]) roles[role] = place[field];
    }
    return roles;
  }

  // One day of the server model → the card's half-hour cells. Unknown parts stay
  // unknown (grey); the reference schedule during ГАВ is shown only as a reference.
  function modelDay(day, date) {
    if (!day || typeof day !== "object") return missingDay("Немає даних РДН");
    if (day.date !== date) return missingDay(day.date && day.date < date ? "Графік застарів" : "Немає даних");
    const status = day.status;
    if (status === "not_published") return missingDay("Графік ще не опубліковано");
    if (!["ok", "no_outages", "emergency"].includes(status)) {
      return missingDay(RDN_REASONS[day.reason] ?? (status === "error" ? "Помилка даних" : "Немає даних"));
    }
    const list = (items) => (Array.isArray(items) ? items : []).filter((item) => item && item.start && item.end);
    const intervals = list(day.intervals);
    const slots = Array(SLOTS_PER_DAY).fill(day.quality === "probable_only" ? "missing" : "live");
    paintEvents(slots, list(day.unknown_intervals), date, "missing");
    paintEvents(slots, intervals.filter((item) => item.kind === "possible"), date, "possible");
    paintEvents(slots, intervals.filter((item) => item.kind === "planned"), date, "planned");
    const result = { slots, note: "", published: true, updated: day.source_updated || null };
    if (status === "emergency") {
      result.emergency = true;
      const reference = list(day.reference_intervals);
      if (reference.length) {
        paintEvents(slots, reference, date, "planned");
        result.reference = true;
      } else if (!intervals.length) {
        return { ...missingDay("ГАВ · графіка немає"), emergency: true };
      }
    }
    if (QUALITY_LABEL[day.quality]) result.quality = day.quality;
    if (day.quality === "probable_only") result.probableOnly = true;
    return result;
  }
  function modelStateNow(attrs, clock) {
    const day = modelDay(attrs?.today, clock.date);
    if (day.emergency) return "emergency";
    if (!day.published) return "missing";
    return day.slots[Math.floor(clock.minutes / MINUTES_PER_SLOT)] ?? "missing";
  }

  const hasPlaces = (config) => Boolean(config?.today_entity || config?.rdn_source_id ||
    (Array.isArray(config?.rdn_sources) && config.rdn_sources.length) ||
    (Array.isArray(config?.locations) && config.locations.some((item) => item?.today_entity || item?.rdn_source_id)));
  const hasLinks = (config) => Boolean(config?.rdn_source_id || (Array.isArray(config?.rdn_sources) && config.rdn_sources.length) ||
    (Array.isArray(config?.locations) && config.locations.some((item) => item?.rdn_source_id)));

  // A place linked to a profile: its adapter and entities come from the profile.
  function linkedPlace(id, override, hass) {
    const profile = rdnProfile(hass, id);
    let base;
    if (profile) {
      const attrs = profile.attributes;
      const source = sourceOfAdapter(attrs.adapter);
      const entityId = profile.entity_id || rdnEntityIds(hass).find((eid) => hass?.states?.[eid] === profile);
      base = { ...placeFromRoles(source, attrs.anchor_entity, attrs.entities), profile: entityId,
        label: String(attrs.label ?? ""), revision: attrs.revision,
        broken: Array.isArray(attrs.broken_roles) ? attrs.broken_roles.filter((role) => typeof role === "string") : [] };
      if (!source) base.unsupported = true;
      rdnCacheStore(id, { adapter: attrs.adapter, anchor_entity: attrs.anchor_entity ?? "", entities: attrs.entities ?? {}, label: attrs.label ?? "" });
    } else {
      const cached = rdnCacheAll()[id];
      base = cached ? { ...placeFromRoles(sourceOfAdapter(cached.adapter), cached.anchor_entity, cached.entities), label: String(cached.label ?? "") }
        : { today: "", tomorrow: "", source: "", status: "", event: "", label: "" };
      if (rdnRegistry(hass).loading) base.loading = true;
      else base.lost = true;
    }
    const name = String(override ?? "").trim();
    return { ...base, key: `rdn:${id}`, link: id, name: name || base.label || "", fixedName: Boolean(name || base.label) };
  }

  function discoverPlaces(hass, source = "alerts") {
    if (source === "dtek") {
      const registry = hass?.entities ?? {};
      return dtekCalendars(hass).map((id) => ({ device: registry[id]?.device_id || "", today: id, tomorrow: id }));
    }
    if (source === "yasno") {
      const registry = hass?.entities ?? {};
      return yasnoSensors(hass).map((id) => ({ device: registry[id]?.device_id || "", today: id, tomorrow: id }));
    }
    if (source === "svitlo") {
      const registry = hass?.entities ?? {};
      return svitloSensors(hass).map((id) => ({ device: registry[id]?.device_id || "", today: id, tomorrow: id }));
    }
    const { registry, candidates, isTomorrow } = scheduleSensors(hass);
    const groups = new Map();
    for (const id of candidates) {
      const device = registry[id]?.device_id || "";
      const key = device || id;
      const group = groups.get(key) ?? { device, today: "", tomorrow: "" };
      if (isTomorrow(id)) group.tomorrow ||= id;
      else group.today ||= id;
      groups.set(key, group);
    }
    return [...groups.values()].filter((group) => group.today);
  }

  const cleanPlaceName = (name) => String(name ?? "")
    .replace(/[\s,·(–—-]*(?:черга|queue|група|group)\s*[\d.]+\)?/giu, "")
    .replace(/\s+/g, " ").trim();

  function placeQueue(entity) {
    const raw = entity?.attributes?.queue;
    return raw == null ? "" : String(raw).trim().replace(/^черга\s+/iu, "");
  }

  // Bulb: masked shapes, so the fill can be a colour or the "possible" stripes.
  const BULB_GLASS = "M12 2a7 7 0 0 0-7 7c0 2.38 1.19 4.47 3 5.74V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.26c1.81-1.27 3-3.36 3-5.74a7 7 0 0 0-7-7z";
  const BULB_BASE = "M9 19.4h6v1.1a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 1 9 20.5z";
  const maskUrl = (d) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='${d}'/></svg>`)}")`;
  const BULB_MARK = "M11.1 5.2h1.8v5.9h-1.8zm0 7.2h1.8v1.8h-1.8z";
  const BULB_LABELS = { live: "світло є", possible: "можливе відключення", planned: "світла немає", missing: "графіка немає",
    emergency: "аварійні відключення" };
  const bulb = (state) =>
    `<span class="bulb b-${state}" role="img" aria-label="${BULB_LABELS[state] ?? ""}"><i class="glass"></i><i class="base"></i>` +
    `${state === "emergency" ? '<i class="mark"></i>' : ""}</span>`;

  // Manual list: the first place lives in today_entity / tomorrow_entity / location
  // (as before 0.6), the rest in `locations`. Auto: the first place plus every
  // other service of the integration; names for them come from `names`.
  const isManual = (config) => config.auto_locations === false || Array.isArray(config.locations);

  function computePlaces(config, hass) {
    const source = sourceOf(config);
    const found = hass ? discoverPlaces(hass, source) : [];
    const deviceOf = (id) => hass?.entities?.[id]?.device_id || "";
    const pairFor = (today) => source !== "alerts" ? today :
      found.find((group) => group.today === today)?.tomorrow ||
      found.find((group) => group.device && group.device === deviceOf(today))?.tomorrow || "";
    const list = [];
    const add = (today, tomorrow, name) => {
      if (!today || list.some((place) => !place.link && place.today === today)) return;
      list.push({ key: today, today, tomorrow: source !== "alerts" ? today : tomorrow || "", name: String(name ?? "").trim(), source });
    };
    const link = (id, name) => {
      if (typeof id !== "string" || !id || list.some((place) => place.link === id)) return;
      list.push(linkedPlace(id, name, hass));
    };
    if (config.rdn_source_id) link(config.rdn_source_id, config.location);
    else add(config.today_entity, (source === "alerts" && config.tomorrow_entity) || pairFor(config.today_entity), config.location);
    if (isManual(config)) {
      for (const item of Array.isArray(config.locations) ? config.locations : []) {
        if (!item || typeof item !== "object") continue;
        if (item.rdn_source_id) link(item.rdn_source_id, item.name);
        else add(item.today_entity, item.tomorrow_entity || pairFor(item.today_entity), item.name);
      }
    } else {
      const own = deviceOf(config.today_entity);
      for (const group of found) {
        if (own && group.device === own) continue;
        add(group.today, group.tomorrow, "");
      }
      // Linked profiles take the place of the found place with the same anchor.
      for (const id of Array.isArray(config.rdn_sources) ? config.rdn_sources : []) {
        if (typeof id !== "string" || !id || list.some((place) => place.link === id)) continue;
        const place = linkedPlace(id, "", hass);
        const at = place.today ? list.findIndex((other) => !other.link && other.source === place.source && other.today === place.today) : -1;
        if (at >= 0) {
          if (!place.fixedName && list[at].name) place.name = list[at].name;
          list[at] = place;
        } else {
          list.push(place);
        }
      }
    }
    const names = config.names && typeof config.names === "object" ? config.names : {};
    const byDevice = new Map();
    for (const [id, entry] of Object.entries(hass?.entities ?? {})) {
      if (!entry?.device_id) continue;
      if (!byDevice.has(entry.device_id)) byDevice.set(entry.device_id, []);
      byDevice.get(entry.device_id).push(id);
    }
    for (const place of list) {
      if (place.link) continue;
      const siblings = byDevice.get(deviceOf(place.today)) ?? [];
      if (place.source === "yasno") {
        const base = place.today.replace(/^sensor\./, "").replace(/_electricity$/, "");
        for (const [key, [domain, suffix]] of Object.entries(YASNO_PARTS)) {
          place[key] = siblings.find((id) => id.startsWith(`${domain}.`) && id.endsWith(suffix)) ||
            (hass?.states?.[`${domain}.${base}${suffix}`] ? `${domain}.${base}${suffix}` : "");
        }
        place.status = "";
        place.event = "";
        continue;
      }
      if (place.source === "dtek") {
        const base = place.today.replace(/^calendar\./, "").replace(/_outage_schedule$/, "");
        place.planned = place.today;
        for (const [key, [domain, suffix]] of Object.entries(DTEK_PARTS)) {
          place[key] = siblings.find((id) => id.startsWith(`${domain}.`) && id.endsWith(suffix) &&
            !(suffix === "_schedule_status" && id.endsWith("_tomorrow_status"))) ||
            (hass?.states?.[`${domain}.${base}${suffix}`] ? `${domain}.${base}${suffix}` : "");
        }
        place.status = "";
        place.event = "";
        continue;
      }
      if (place.source === "svitlo") {
        const guess = place.today.replace(/^sensor\./, "binary_sensor.").replace(/_electricity$/, "_emergency_outages");
        place.emergency = siblings.find((id) => id.startsWith("binary_sensor.") && id.endsWith("_emergency_outages")) ||
          (hass?.states?.[guess] ? guess : "");
        place.status = "";
        place.event = "";
        continue;
      }
      place.status = siblings.find((id) => id.startsWith("sensor.") && id.endsWith("_data_status")) || "";
      place.event = siblings.find((id) => id.startsWith("event.") && id.endsWith("_schedule_change")) || "";
    }
    for (const place of list) {
      if (!place.today) {
        if (!place.name) place.name = "Профіль РДН";
        continue;
      }
      const source = place.source;
      const device = hass?.devices?.[deviceOf(place.today)];
      place.device = device?.name_by_user || device?.name || "";
      const friendly = hass?.states?.[place.today]?.attributes?.friendly_name ?? "";
      place.autoName = source === "dtek"
        ? cleanPlaceName(device?.name_by_user) || dtekRegion(hass, place.today) || cleanPlaceName(device?.name)
        : source === "yasno"
        ? cleanPlaceName(device?.name_by_user) || yasnoPlaceName(device?.name) ||
          yasnoPlaceName(friendly.replace(/\s*electricity\s*$/i, ""))
        : source === "svitlo"
        ? cleanPlaceName(device?.name_by_user) || regionLabel(hass?.states?.[place.today]?.attributes?.region)
        : cleanPlaceName(device?.name_by_user) || cleanPlaceName(device?.name) ||
          cleanPlaceName(hass?.states?.[place.today]?.attributes?.area);
      if (!place.name) place.name = (place.link ? "" : String(names[place.today] ?? "").trim()) || place.autoName;
    }
    return list;
  }

  // Emergency outages (ГАВ): the integration reports them on its "data status"
  // sensor; the schedule sensors go unavailable, while the schedule published by
  // the operator stays on the "schedule change" event.
  function isEmergency(statusEntity, which) {
    const attrs = statusEntity?.attributes ?? {};
    return attrs[`${which}_schedule_status`] === "emergency" || attrs[`${which}_source_status`] === "EmergencyShutdowns";
  }

  function publishedDay(eventEntity, date) {
    const changes = eventEntity?.attributes?.changes;
    if (!Array.isArray(changes)) return null;
    const entry = changes.find((item) => item && item.date === date);
    if (!entry) return null;
    const planned = Array.isArray(entry.planned) ? entry.planned : Array.isArray(entry.after) ? entry.after : null;
    if (!planned) return null;
    const slots = Array(SLOTS_PER_DAY).fill("live");
    const possible = Array.isArray(entry.possible) ? entry.possible : [];
    if (!paintPeriods(slots, possible, "possible") || !paintPeriods(slots, planned, "planned")) return null;
    return { slots, note: "", published: true };
  }

  function withEmergency(day, statusEntity, eventEntity, which, date) {
    if (!isEmergency(statusEntity, which)) return day;
    const base = day.published ? day : publishedDay(eventEntity, date) ??
      missingDay("Аварійні відключення · графіка немає");
    return { ...base, emergency: true };
  }

  function placeStateNow(hass, place, clock) {
    if (place.profile) return modelStateNow(hass?.states?.[place.profile]?.attributes, clock);
    if (place.link && (!place.today || place.loading)) return "missing";
    const states = hass?.states ?? {};
    if (place.source === "dtek") {
      if (dtekEmergency(hass, place)) return "emergency";
      if (states[place.planned]?.state === "on") return "planned";
      if (states[place.probable]?.state === "on") return "possible";
      return states[place.planned] ? "live" : "missing";
    }
    if (place.source === "yasno") {
      if (states[place.statusToday]?.state === "emergency_shutdowns") return "emergency";
      const now = states[place.today]?.state;
      return now === "outage" ? "planned" : now === "normal" ? "live" : "missing";
    }
    if (place.source === "svitlo") {
      if (states[place.emergency]?.state === "on") return "emergency";
      const day = halfDay(states[place.today]?.attributes?.today_48half, "");
      return day.slots[Math.floor(clock.minutes / MINUTES_PER_SLOT)] ?? "missing";
    }
    if (isEmergency(states[place.status], "today")) return "emergency";
    let day = readDay(place.today, states[place.today], clock.date);
    if (!day.published && place.tomorrow) day = readDay(place.tomorrow, states[place.tomorrow], clock.date);
    return day.slots[Math.floor(clock.minutes / MINUTES_PER_SLOT)] ?? "missing";
  }

  // ---------------------------------------------------------------------------
  // Credits. Self-contained: own data, styles, markup and handlers, so it keeps
  // working even if the heart/support menu above is removed.
  // Opens after 5 quick taps on the bottom strip of the card, below the line.
  // ---------------------------------------------------------------------------
  const Credits = (() => {
    const TAPS = 5;
    const TAP_GAP = 1500;
    const data = JSON.parse(new TextDecoder().decode(
      Uint8Array.from(atob("eyJ0aXRsZSI6ICLQn9GW0LTRgtGA0LjQvNCw0YLQuCDQsNCy0YLQvtGA0LAiLCAic3ViIjogItCT0YDQsNGE0ZbQuiDQstGW0LTQutC70Y7Rh9C10L3RjCDCtyDQotCV0KXQndGW0JrQkCIsICJqYXJOYW1lIjogItCR0LDQvdC60LAgSC1BdXRvINGC0LAg0KLQldCl0J3RltCa0JAiLCAiamFyIjogImh0dHBzOi8vc2VuZC5tb25vYmFuay51YS9qYXIvOVRXR1RVQndVZCIsICJjaGFubmVsIjogImh0dHBzOi8vd3d3LnlvdXR1YmUuY29tL0BURVhIaUtBMjAyNCIsICJjYXJkIjogIjQ4NzQgMTAwMCAyNTg5IDczNTkiLCAiZ29hbCI6ICI1MCAwMDAg4oK0IiwgInFyU2l6ZSI6IDM3LCAicXIiOiAiTTQgNGg3djFoLTd6TTEyIDRoMXYxaC0xek0xNyA0aDF2MWgtMXpNMTkgNGgydjFoLTJ6TTI2IDRoN3YxaC03ek00IDVoMXYxaC0xek0xMCA1aDF2MWgtMXpNMTIgNWgxdjFoLTF6TTE1IDVoMnYxaC0yek0yMyA1aDJ2MWgtMnpNMjYgNWgxdjFoLTF6TTMyIDVoMXYxaC0xek00IDZoMXYxaC0xek02IDZoM3YxaC0zek0xMCA2aDF2MWgtMXpNMTIgNmgydjFoLTJ6TTE2IDZoMXYxaC0xek0xOCA2aDF2MWgtMXpNMjAgNmg1djFoLTV6TTI2IDZoMXYxaC0xek0yOCA2aDN2MWgtM3pNMzIgNmgxdjFoLTF6TTQgN2gxdjFoLTF6TTYgN2gzdjFoLTN6TTEwIDdoMXYxaC0xek0xMiA3aDN2MWgtM3pNMTYgN2gxdjFoLTF6TTE4IDdoM3YxaC0zek0yMiA3aDJ2MWgtMnpNMjYgN2gxdjFoLTF6TTI4IDdoM3YxaC0zek0zMiA3aDF2MWgtMXpNNCA4aDF2MWgtMXpNNiA4aDN2MWgtM3pNMTAgOGgxdjFoLTF6TTEzIDhoMnYxaC0yek0xNiA4aDJ2MWgtMnpNMjAgOGgxdjFoLTF6TTIyIDhoMXYxaC0xek0yNCA4aDF2MWgtMXpNMjYgOGgxdjFoLTF6TTI4IDhoM3YxaC0zek0zMiA4aDF2MWgtMXpNNCA5aDF2MWgtMXpNMTAgOWgxdjFoLTF6TTEyIDloM3YxaC0zek0xNyA5aDF2MWgtMXpNMjAgOWgxdjFoLTF6TTIyIDloMnYxaC0yek0yNiA5aDF2MWgtMXpNMzIgOWgxdjFoLTF6TTQgMTBoN3YxaC03ek0xMiAxMGgxdjFoLTF6TTE0IDEwaDF2MWgtMXpNMTYgMTBoMXYxaC0xek0xOCAxMGgxdjFoLTF6TTIwIDEwaDF2MWgtMXpNMjIgMTBoMXYxaC0xek0yNCAxMGgxdjFoLTF6TTI2IDEwaDd2MWgtN3pNMTQgMTFoMnYxaC0yek0xOCAxMWgydjFoLTJ6TTIxIDExaDN2MWgtM3pNNCAxMmgydjFoLTJ6TTggMTJoM3YxaC0zek0xNCAxMmgxdjFoLTF6TTE2IDEyaDF2MWgtMXpNMjAgMTJoM3YxaC0zek0yNCAxMmgxdjFoLTF6TTI3IDEyaDF2MWgtMXpNMjkgMTJoNHYxaC00ek00IDEzaDF2MWgtMXpNNyAxM2gxdjFoLTF6TTkgMTNoMXYxaC0xek0xMSAxM2gxdjFoLTF6TTE3IDEzaDJ2MWgtMnpNMjAgMTNoM3YxaC0zek0yNiAxM2gxdjFoLTF6TTI4IDEzaDV2MWgtNXpNNiAxNGgxdjFoLTF6TTEwIDE0aDJ2MWgtMnpNMTMgMTRoMnYxaC0yek0xOCAxNGgzdjFoLTN6TTIyIDE0aDF2MWgtMXpNMjcgMTRoMXYxaC0xek0zMiAxNGgxdjFoLTF6TTUgMTVoMnYxaC0yek04IDE1aDF2MWgtMXpNMTIgMTVoMnYxaC0yek0xNiAxNWgxdjFoLTF6TTE5IDE1aDF2MWgtMXpNMjEgMTVoNXYxaC01ek0yOSAxNWgxdjFoLTF6TTMxIDE1aDJ2MWgtMnpNNSAxNmgzdjFoLTN6TTEwIDE2aDN2MWgtM3pNMTUgMTZoMXYxaC0xek0xNyAxNmgydjFoLTJ6TTIwIDE2aDJ2MWgtMnpNMjQgMTZoMnYxaC0yek0zMSAxNmgxdjFoLTF6TTQgMTdoMXYxaC0xek02IDE3aDF2MWgtMXpNMTEgMTdoNHYxaC00ek0xNiAxN2gxdjFoLTF6TTE4IDE3aDF2MWgtMXpNMjAgMTdoM3YxaC0zek0yNiAxN2g3djFoLTd6TTYgMThoNnYxaC02ek0xNSAxOGg1djFoLTV6TTI0IDE4aDF2MWgtMXpNMjcgMThoNHYxaC00ek0zMiAxOGgxdjFoLTF6TTQgMTloMXYxaC0xek03IDE5aDN2MWgtM3pNMTEgMTloMXYxaC0xek0xMyAxOWgxdjFoLTF6TTE1IDE5aDF2MWgtMXpNMTcgMTloMXYxaC0xek0yMSAxOWgxdjFoLTF6TTI2IDE5aDF2MWgtMXpNMjggMTloMXYxaC0xek0zMSAxOWgydjFoLTJ6TTQgMjBoMnYxaC0yek03IDIwaDF2MWgtMXpNOSAyMGgzdjFoLTN6TTE0IDIwaDF2MWgtMXpNMTYgMjBoMnYxaC0yek0yMSAyMGgxdjFoLTF6TTIzIDIwaDN2MWgtM3pNMzEgMjBoMXYxaC0xek00IDIxaDF2MWgtMXpNNiAyMWgydjFoLTJ6TTkgMjFoMXYxaC0xek0xMyAyMWgydjFoLTJ6TTE3IDIxaDJ2MWgtMnpNMjAgMjFoMXYxaC0xek0yMiAyMWgxdjFoLTF6TTI2IDIxaDR2MWgtNHpNMzEgMjFoMnYxaC0yek02IDIyaDJ2MWgtMnpNMTAgMjJoM3YxaC0zek0xNCAyMmgxdjFoLTF6TTE5IDIyaDF2MWgtMXpNMjEgMjJoMXYxaC0xek0zMCAyMmgxdjFoLTF6TTMyIDIyaDF2MWgtMXpNNiAyM2g0djFoLTR6TTEzIDIzaDJ2MWgtMnpNMTYgMjNoMXYxaC0xek0xOCAyM2gxdjFoLTF6TTIxIDIzaDN2MWgtM3pNMzEgMjNoMnYxaC0yek00IDI0aDJ2MWgtMnpNOCAyNGg2djFoLTZ6TTE1IDI0aDF2MWgtMXpNMTcgMjRoMnYxaC0yek0yMCAyNGgydjFoLTJ6TTIzIDI0aDd2MWgtN3pNMzIgMjRoMXYxaC0xek0xMiAyNWgxdjFoLTF6TTE2IDI1aDF2MWgtMXpNMjAgMjVoMXYxaC0xek0yMyAyNWgydjFoLTJ6TTI4IDI1aDF2MWgtMXpNMzIgMjVoMXYxaC0xek00IDI2aDd2MWgtN3pNMTMgMjZoMXYxaC0xek0xNSAyNmg2djFoLTZ6TTIzIDI2aDJ2MWgtMnpNMjYgMjZoMXYxaC0xek0yOCAyNmgzdjFoLTN6TTMyIDI2aDF2MWgtMXpNNCAyN2gxdjFoLTF6TTEwIDI3aDF2MWgtMXpNMTIgMjdoMXYxaC0xek0xNSAyN2gxdjFoLTF6TTE3IDI3aDF2MWgtMXpNMTkgMjdoMXYxaC0xek0yMSAyN2gxdjFoLTF6TTIzIDI3aDJ2MWgtMnpNMjggMjdoMXYxaC0xek00IDI4aDF2MWgtMXpNNiAyOGgzdjFoLTN6TTEwIDI4aDF2MWgtMXpNMTIgMjhoMnYxaC0yek0xNiAyOGgydjFoLTJ6TTIwIDI4aDEwdjFoLTEwek0zMSAyOGgxdjFoLTF6TTQgMjloMXYxaC0xek02IDI5aDN2MWgtM3pNMTAgMjloMXYxaC0xek0xNCAyOWgxdjFoLTF6TTE3IDI5aDJ2MWgtMnpNMjAgMjloM3YxaC0zek0yNSAyOWgxdjFoLTF6TTMyIDI5aDF2MWgtMXpNNCAzMGgxdjFoLTF6TTYgMzBoM3YxaC0zek0xMCAzMGgxdjFoLTF6TTE0IDMwaDF2MWgtMXpNMTkgMzBoMXYxaC0xek0yMiAzMGg0djFoLTR6TTI5IDMwaDR2MWgtNHpNNCAzMWgxdjFoLTF6TTEwIDMxaDF2MWgtMXpNMTIgMzFoMXYxaC0xek0xNiAzMWgxdjFoLTF6TTE4IDMxaDV2MWgtNXpNMjQgMzFoMXYxaC0xek0yOCAzMWgydjFoLTJ6TTMxIDMxaDJ2MWgtMnpNNCAzMmg3djFoLTd6TTEyIDMyaDR2MWgtNHpNMTcgMzJoNnYxaC02ek0yNCAzMmgxdjFoLTF6TTI2IDMyaDF2MWgtMXpNMjggMzJoMXYxaC0xek0zMSAzMmgxdjFoLTF6In0="), (c) => c.charCodeAt(0))));
    const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const svg = (d, cls) => `<svg class="cr-i ${cls || ""}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
    const css = `
      .cr-zone { min-height:14px; }
      .cr-pop { position:absolute; right:10px; bottom:10px; z-index:30; display:flex; flex-direction:column; gap:8px;
        width:300px; max-width:calc(100% - 20px); padding:10px; border:1px solid var(--edge, #434c3b); border-radius:12px;
        background:var(--popbg, #2c3428); color:var(--ink, #f3f1e8); box-shadow:0 10px 28px var(--shadow, rgba(0,0,0,.45)); }
      .cr-pop * { box-sizing:border-box; }
      .cr-i { display:block; width:15px; height:15px; fill:currentColor; }
      .cr-top { display:flex; align-items:center; gap:6px; }
      .cr-top div { flex:1; min-width:0; }
      .cr-t { font-size:13px; font-weight:500; }
      .cr-v { font-size:10px; color:var(--quiet, #b9c2ae); }
      .cr-x { display:flex; align-items:center; justify-content:center; width:24px; height:24px; padding:0; border:1px solid transparent;
        border-radius:8px; background:transparent; color:var(--quiet, #b9c2ae); cursor:pointer; }
      .cr-x:hover { border-color:var(--edge, #434c3b); color:var(--ink, #f3f1e8); }
      .cr-row { display:flex; align-items:center; gap:9px; }
      .cr-qr { display:block; flex:none; width:76px; height:76px; padding:3px; border-radius:5px; background:#ffffff; }
      .cr-info { min-width:0; font-size:11px; line-height:1.35; color:var(--quiet, #b9c2ae); }
      .cr-info b { display:block; font-size:12px; font-weight:500; color:var(--ink, #f3f1e8); }
      .cr-card { display:flex; align-items:center; gap:5px; margin-top:4px; font-size:12px; color:var(--ink, #f3f1e8); white-space:nowrap; }
      .cr-copy { display:flex; align-items:center; justify-content:center; width:22px; height:22px; padding:0; border:1px solid var(--edge, #434c3b);
        border-radius:5px; background:var(--sf, #252b22); color:var(--ink, #f3f1e8); cursor:pointer; }
      .cr-links { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      .cr-links a { display:flex; align-items:center; justify-content:center; gap:5px; padding:6px; border-radius:7px; color:#ffffff;
        font-size:12px; font-weight:500; text-decoration:none; white-space:nowrap; }
      .cr-links .cr-m { background:#101012; border:1px solid #666666; }
      .cr-links .cr-y { background:#d32f2f; }
      .cr-x:focus-visible, .cr-copy:focus-visible, .cr-pop a:focus-visible { outline:2px solid var(--fcink, #f6cd65); outline-offset:2px; }
    `;
    const P = {
      close: "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
      copy: "M19 21H8V7h11m0-2H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2m-3-4H4a2 2 0 0 0-2 2v14h2V3h12z",
      check: "M21 7 9 19l-5.5-5.5 1.41-1.41L9 16.17 19.59 5.59z",
      heart: "M12 21.35l-1.45-1.32C5.4 15.36 2 12.27 2 8.5 2 5.41 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.08C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.41 22 8.5c0 3.77-3.4 6.86-8.55 11.54z",
      play: "M10 15l5.19-3L10 9zm11.56-7.83c.13.47.22 1.1.28 1.9.07.8.1 1.49.1 2.09L22 12c0 2.19-.16 3.8-.44 4.83-.25.9-.83 1.48-1.73 1.73-.47.13-1.33.22-2.65.28-1.3.07-2.49.1-3.59.1L12 19c-4.19 0-6.8-.16-7.83-.44-.9-.25-1.48-.83-1.73-1.73-.13-.47-.22-1.1-.28-1.9-.07-.8-.1-1.49-.1-2.09L2 12c0-2.19.16-3.8.44-4.83.25-.9.83-1.48 1.73-1.73.47-.13 1.33-.22 2.65-.28 1.3-.07 2.49-.1 3.59-.1L12 5c4.19 0 6.8.16 7.83.44.9.25 1.48.83 1.73 1.73",
    };
    const state = new WeakMap();
    const get = (host) => {
      if (!state.has(host)) state.set(host, { open: false, taps: 0, last: 0, copied: false });
      return state.get(host);
    };

    function markup(host, version) {
      const s = get(host);
      if (!s.open) return "";
      const n = data.qrSize;
      return `<div class="cr-pop" data-cr="pop" role="dialog" aria-label="${esc(data.title)}">
        <div class="cr-top"><div><div class="cr-t">${esc(data.title)}</div><div class="cr-v">${esc(data.sub)} · ${esc(version)}</div></div>
          <button type="button" class="cr-x" data-cr="close" aria-label="Закрити">${svg(P.close)}</button></div>
        <div class="cr-row">
          <a href="${esc(data.jar)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(data.jarName)}">
            <svg class="cr-qr" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="QR · ${esc(data.jarName)}">
              <rect width="${n}" height="${n}" fill="#ffffff"/><path fill="#000000" d="${data.qr}"/></svg></a>
          <div class="cr-info"><b>${esc(data.jarName)}</b>Ціль: ${esc(data.goal)}
            <div class="cr-card"><span>${esc(data.card)}</span>
              <button type="button" class="cr-copy" data-cr="copy" aria-label="Скопіювати номер картки">${svg(s.copied ? P.check : P.copy)}</button></div></div>
        </div>
        <div class="cr-links">
          <a class="cr-m" href="${esc(data.jar)}" target="_blank" rel="noopener noreferrer">${svg(P.heart)}Банка monobank</a>
          <a class="cr-y" href="${esc(data.channel)}" target="_blank" rel="noopener noreferrer">${svg(P.play)}Канал YouTube</a>
        </div></div>`;
    }

    async function copy(host, rerender) {
      const text = data.card.replace(/\s/g, "");
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch (error) {
        const area = document.createElement("textarea");
        area.value = text; area.style.position = "fixed"; area.style.opacity = "0";
        document.body.appendChild(area); area.select();
        try { ok = document.execCommand("copy"); } catch (fallbackError) { ok = false; }
        area.remove();
      }
      if (!ok) return;
      const s = get(host);
      s.copied = true; rerender();
      setTimeout(() => { s.copied = false; if (s.open) rerender(); }, 1500);
    }

    // Returns true when the click was consumed here.
    function onClick(host, event, rerender) {
      const s = get(host);
      const target = event.target;
      const inPop = target.closest?.('[data-cr="pop"]');
      if (s.open) {
        const action = target.closest?.("[data-cr]")?.dataset.cr;
        if (action === "copy") { copy(host, rerender); return true; }
        if (inPop && action !== "close") return true;
        s.open = false; rerender(); return true;
      }
      if (!target.closest?.('[data-cr="zone"]')) { s.taps = 0; return false; }
      const now = Date.now();
      s.taps = now - s.last > TAP_GAP ? 1 : s.taps + 1;
      s.last = now;
      if (s.taps < TAPS) return false;
      s.taps = 0; s.open = true; rerender();
      return true;
    }

    function close(host) {
      const s = get(host);
      if (!s.open) return false;
      s.open = false;
      return true;
    }

    const isOpen = (host) => get(host).open;
    return { css, markup, onClick, close, isOpen };
  })();

  const STYLES = `
    :host { display:block; min-width:0; }
    * { box-sizing:border-box; }
    ha-card {
      display:block; position:relative; padding:0; border:1px solid var(--frameEdge); border-radius:17px;
      background:var(--sf); color:var(--ink); overflow:visible;
      font:400 14px/1.35 var(--paper-font-common-base_-_font-family, Roboto, system-ui, sans-serif);
      font-variant-numeric:tabular-nums; -webkit-tap-highlight-color:transparent;
    }
    ha-card.framed { padding:6px; border-radius:13px; background:var(--frame); }
    .screen { position:relative; padding:16px 14px; border-radius:16px; background:var(--sf); }
    ha-card.framed .screen { border-radius:6px; }
    button { font:inherit; color:inherit; }
    .icon { display:block; width:18px; height:18px; fill:currentColor; }
    header { display:flex; align-items:center; gap:6px; min-width:0; }
    h2 { flex:1; min-width:0; margin:0; font-size:18px; font-weight:500; color:var(--ink); overflow-wrap:anywhere; }
    .location { font-size:12px; color:var(--quiet); text-align:end; overflow-wrap:anywhere; margin-inline-end:2px; }
    .ib {
      display:flex; align-items:center; justify-content:center; flex:none; width:30px; height:30px; padding:0;
      border:1px solid transparent; border-radius:8px; background:transparent; color:var(--quiet); cursor:pointer;
    }
    .ib:hover, .ib.open { background:var(--fc); border-color:var(--edge); color:var(--ink); }
    .ib:focus-visible, .seg button:focus-visible, .bar:focus-visible, a:focus-visible { outline:2px solid var(--fcink); outline-offset:2px; }
    .ib.heart { color:var(--fcink); }
    .ib.small { width:24px; height:24px; }
    .ib, .eyeb, .dname { position:relative; }
    .ib::after, .eyeb::after { content:""; position:absolute; inset:-7px -2px; }
    .dname::after { content:""; position:absolute; inset:-10px -6px; }
    .ib.small .icon { width:15px; height:15px; }

    .dfill { flex:1; min-width:0; display:flex; justify-content:flex-end; align-self:stretch; align-items:center; }
    .dnote { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--quiet); font-size:13px; font-weight:500; }
    .dnote.sel { color:var(--fcink); }
    .dnote.emnote { color:var(--em); font-size:12px; font-weight:400; }
    .pop.place .mi em.lost { color:var(--em); font-style:normal; }
    .bar.em { outline:1.5px solid var(--em); outline-offset:2px; border-radius:8px; }

    .day-head { display:flex; align-items:center; gap:6px; min-height:24px; margin-top:12px; user-select:none; -webkit-user-select:none; }
    .day.today .day-head { margin-top:14px; }
    .day-head h3 { flex:none; margin:0; font-size:14px; font-weight:500; color:var(--gr); line-height:20px; }
    .dname { padding:0; border:0; background:none; color:inherit; font:inherit; cursor:pointer; }
    .dname:focus-visible, .eyeb:focus-visible { outline:2px solid var(--gr); outline-offset:2px; border-radius:4px; }
    .eyeb { display:flex; align-items:center; justify-content:center; flex:none; width:28px; height:24px; padding:0; border:0; border-radius:6px;
      background:transparent; color:var(--gr); cursor:pointer; }
    .eyeb.hide { color:var(--quiet); }
    .eyeb:hover, .eyeb.open { background:var(--fc); }
    .eyeb .icon { width:19px; height:19px; }
    .eyeA { position:relative; display:block; }
    .eyeA b { position:absolute; right:-5px; bottom:-4px; width:11px; height:11px; border-radius:50%; background:var(--sf);
      box-shadow:0 0 0 1.2px var(--gr); color:var(--gr); font-size:8px; font-weight:700; line-height:11px; text-align:center; }
    .day.tomorrow .pop.tmr { top:calc(100% + 8px); bottom:auto; left:-6px; right:auto; }
    .day.tomorrow .pop.tmr::before { top:-6px; bottom:auto; left:14px; right:auto; transform:rotate(45deg); }
    .tanchor { position:relative; display:inline-flex; flex:none; }
    .place-anchor { flex:1; min-width:0; }
    .place-btn { display:flex; align-items:center; gap:7px; flex:1; min-width:0; max-width:100%; padding:2px 6px 2px 0; border:0; border-radius:8px;
      background:transparent; color:var(--ink); font:inherit; text-align:start; cursor:pointer; white-space:nowrap; }
    .place-btn:focus-visible { outline:2px solid var(--fcink); outline-offset:2px; }
    .place-btn .pbig { min-width:0; overflow:hidden; text-overflow:ellipsis; font-size:18px; font-weight:500; }
    .place-btn .psmall { flex:none; color:var(--quiet); font-size:12px; }
    .place-btn .chev { flex:none; width:18px; height:18px; color:var(--quiet); transition:transform .15s; }
    .place-btn.open .chev { transform:rotate(180deg); }
    .place-btn:hover .chev { color:var(--ink); }
    .pop.tmr.place { left:0; right:auto; top:calc(100% + 8px); bottom:auto; width:max-content; min-width:240px; max-width:min(340px, 88vw); }
    .pop.tmr.place::before { top:-6px; bottom:auto; left:14px; right:auto; transform:rotate(45deg); }
    .pop.tmr.place .mi { font-size:14px; padding:9px 8px; }
    .pop.tmr .mi > .bulb { display:inline-block; flex:none; }
    .mi .pname { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .mi .pname em { font-style:normal; color:var(--quiet); font-size:12px; }
    .bulb { position:relative; flex:none; display:inline-block; width:20px; height:20px; }
    .bulb i { position:absolute; inset:0; -webkit-mask:var(--m) center / contain no-repeat; mask:var(--m) center / contain no-repeat; }
    .bulb .glass { --m:${maskUrl(BULB_GLASS)}; }
    .bulb .base { --m:${maskUrl(BULB_BASE)}; background:var(--quiet); opacity:.8; }
    .b-live .glass { background:var(--live); }
    .b-live { filter:drop-shadow(0 0 3px var(--glow)); }
    .b-possible .glass { background:repeating-linear-gradient(135deg, var(--pos) 0 2px, var(--posS) 2px 4px); }
    .b-planned .glass { background:#141612; }
    .b-planned, .b-missing { filter:drop-shadow(0 0 .6px var(--bulbEdge)) drop-shadow(0 0 .6px var(--bulbEdge)); }
    .b-missing .glass { background:var(--off); }
    .bulb .mark { --m:${maskUrl(BULB_MARK)}; background:var(--em); }
    .b-emergency .glass { background:#141612; }
    .b-emergency { filter:drop-shadow(0 0 .7px var(--em)) drop-shadow(0 0 .7px var(--em)) drop-shadow(0 0 3px var(--emSoft)); }
    .pop.tmr { top:auto; right:-4px; bottom:calc(100% + 8px); width:248px; max-width:80vw; gap:2px; padding:6px; text-align:start; }
    .pop.tmr::before { top:auto; bottom:-6px; right:22px; transform:rotate(225deg); }
    .pop.tmr .title { margin:0; padding:4px 8px 6px; font-size:11px; }
    .mi { display:flex; align-items:center; gap:9px; width:100%; padding:7px 8px; border:0; border-radius:8px;
      background:transparent; color:var(--ink); font:inherit; font-size:13px; line-height:1.25; text-align:start; cursor:pointer; }
    .mi:hover { background:var(--fc); }
    .mi:focus-visible { outline:2px solid var(--fcink); outline-offset:-2px; }
    .mi > .icon { flex:none; width:17px; height:17px; color:var(--quiet); }
    .pop.tmr .mi > span { display:block; flex:1; min-width:0; }
    .pop.tmr .tanchor { gap:0; }
    .mi small { display:block; margin-top:1px; color:var(--quiet); font-size:11px; }
    .mi .ck { margin-inline-start:auto; color:var(--fcink); visibility:hidden; }
    .mi.on .ck { visibility:visible; }
    .mi.on > .icon:first-child { color:var(--fcink); }
    .timeline { position:relative; margin-top:8px; }
    .day.today .timeline { margin-top:30px; }
    ha-card.compact .screen { padding:10px 12px 9px; }
    .compact-head { gap:4px; }
    .compact-head .place-anchor { flex:0 1 auto; }
    .compact-head .place-btn .pbig, .cname .pbig { font-size:16px; }
    .cname { display:flex; align-items:center; gap:7px; min-width:0; color:var(--ink); white-space:nowrap; }
    .cname .pbig { min-width:0; overflow:hidden; text-overflow:ellipsis; font-weight:500; }
    .hsp { flex:1; align-self:stretch; min-width:8px; }
    ha-card.compact .day.today .timeline { margin-top:31px; }
    ha-card.compact .bar { height:18px; }
    ha-card.compact .bar { cursor:default; }
    ha-card.compact .now { height:28px; }
    ha-card.compact .labels { margin-top:3px; }
    ha-card.compact .day.today .timeline.ctmr { margin-top:6px; }
    .bar { position:relative; height:22px; cursor:pointer; outline:none; }
    .bar.band { border-radius:6px; overflow:hidden; box-shadow:0 0 0 1px var(--ring); }
    .bar.cubes { container-type:inline-size; }
    .cube { position:absolute; top:0; bottom:0; border-radius:4px; overflow:hidden; box-shadow:0 0 0 1px var(--ring); }
    .cube-inner { position:absolute; top:0; bottom:0; width:100cqw; }
    .pill { position:absolute; top:0; bottom:0; border-radius:11px; overflow:hidden; box-shadow:0 0 0 1px var(--ring); }
    .seg { position:absolute; top:0; bottom:0; overflow:hidden; }
    .k-live { background:var(--live); }
    .k-planned { background:var(--plan); }
    .k-missing { background:var(--off); }
    .k-possible { background:repeating-linear-gradient(135deg, var(--pos) 0 2.5px, var(--posS) 2.5px 5px); }
    .tick { position:absolute; top:0; bottom:0; width:1px; transform:translateX(-50%); background:var(--tickD); pointer-events:none; }
    .k-planned .tick { background:var(--tickL); }
    .k-missing .tick { background:var(--tickO); }
    .past { position:absolute; top:0; bottom:0; left:0; background:var(--past); pointer-events:none; }
    .empty { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; padding:0 6px;
      color:var(--quiet); font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; pointer-events:none; z-index:1; }
    .selbox { position:absolute; top:0; bottom:0; border-radius:5px; box-shadow:inset 0 0 0 2px var(--ink); pointer-events:none; z-index:1; }
    .bar.pills .selbox { border-radius:11px; }
    .labels { position:relative; height:14px; margin-top:4px; }
    .labels span { position:absolute; transform:translateX(-50%); color:var(--quiet); font-size:10px; line-height:14px; }
    .labels span.q { opacity:.55; }
    .labels span.j { top:-1px; color:var(--ink); font-size:13px; font-weight:500; line-height:16px; }
    .labels span.jl { transform:translateX(-88%); }
    .labels span.jr { transform:translateX(-12%); }
    .labels span.njp { display:none; }
    .labels { height:16px; }
    .now { position:absolute; top:-5px; width:2px; height:32px; transform:translateX(-50%); border-radius:2px;
      background:var(--gr); box-shadow:0 0 3px var(--grGlow); z-index:2; pointer-events:none; }
    .clock { position:absolute; top:-28px; transform:translateX(-50%); padding:0 7px; border-radius:7px;
      border:1.5px solid var(--gr); background:var(--sf); box-shadow:0 0 3px var(--grGlow);
      color:var(--gr); font-size:12px; font-weight:600; line-height:17px; z-index:2; pointer-events:none; white-space:nowrap; }


    .pop {
      position:absolute; top:50px; right:10px; z-index:20; display:flex; flex-direction:column;
      padding:10px; border:1px solid var(--edge); border-radius:12px; background:var(--popbg);
      box-shadow:0 10px 28px var(--shadow);
    }
    .pop::before { content:""; position:absolute; top:-6px; width:10px; height:10px; background:var(--popbg);
      border-left:1px solid var(--edge); border-top:1px solid var(--edge); transform:rotate(45deg); }
    .pop.settings { width:300px; max-width:calc(100% - 20px); gap:8px; }
    .pop.settings .row { display:grid; grid-template-columns:64px minmax(0,1fr); align-items:center; gap:8px; }
    .pop.settings .row .title { margin:0; }
    .pop.settings::before { right:16px; }
    .pop.support { width:300px; max-width:calc(100% - 20px); gap:8px; }
    .pop.support::before { right:52px; }
    .pop .title { margin-bottom:5px; color:var(--quiet); font-size:12px; }
    .pop .sep { height:1px; margin:0 -10px; background:var(--edge); }
    .seg-group { display:flex; overflow:hidden; border:1px solid var(--edge); border-radius:8px; background:var(--sf); }
    .seg-group button { display:flex; flex:1; align-items:center; justify-content:center; gap:5px; min-width:0;
      padding:6px 4px; border:0; background:var(--sf); color:var(--ink); font-size:12px; cursor:pointer; white-space:nowrap; }
    .seg-group button + button { border-left:1px solid var(--edge); }
    .seg-group button:hover { background:var(--fc); }
    .seg-group button.on { background:var(--live); color:var(--onlive); }
    .seg-group .icon { width:13px; height:13px; }
    .dots { display:inline-flex; gap:2px; } .dots b { display:inline-block; width:7px; height:9px; border-radius:2px; box-shadow:0 0 0 1px rgba(0,0,0,.25); }
    .swatch { display:inline-block; width:10px; height:10px; border-radius:2px; outline:1px solid var(--edge); }

    .sup-top { display:flex; align-items:center; gap:6px; }
    .sup-top div { flex:1; min-width:0; }
    .sup-title { color:var(--ink); font-size:13px; font-weight:500; }
    .sup-version { color:var(--quiet); font-size:10px; }
    .sup-row { display:flex; align-items:center; gap:9px; }
    .qr { display:block; flex:none; width:76px; height:76px; padding:3px; border-radius:5px; background:#ffffff; }
    .sup-info { min-width:0; color:var(--quiet); font-size:11px; line-height:1.35; }
    .sup-info b { display:block; color:var(--ink); font-size:12px; font-weight:500; }
    .card-no { display:flex; align-items:center; gap:5px; margin-top:4px; color:var(--ink); font-size:12px; white-space:nowrap; }
    .copy { display:flex; align-items:center; justify-content:center; width:22px; height:22px; padding:0;
      border:1px solid var(--edge); border-radius:5px; background:var(--sf); color:var(--ink); cursor:pointer; }
    .copy .icon { width:13px; height:13px; }
    .sup-links { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
    .sup-links a { display:flex; align-items:center; justify-content:center; gap:5px; padding:6px; border-radius:7px;
      color:#ffffff; font-size:12px; font-weight:500; text-decoration:none; white-space:nowrap; }
    .sup-links a .icon { width:15px; height:15px; }
    .sup-links .mono { background:#101012; border:1px solid #666666; }
    .sup-links .yt { background:#d32f2f; }
    .thumbs { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:5px; }
    .thumbs a { display:block; aspect-ratio:16 / 9; overflow:hidden; border:1px solid var(--edge); border-radius:5px; }
    .thumbs img { display:block; width:100%; height:100%; object-fit:cover; }

    @container (max-width: 400px) {
      .labels span { font-size:9px; letter-spacing:-.3px; }
      .labels span.j { font-size:12px; letter-spacing:-.3px; }
    }
    @container (max-width: 360px) {
      .labels span.odd, .labels span.nj { display:none; }
      .location { display:none; }
    }
    :host { container-type:inline-size; }
  `;

  class GrafikTehnikCard extends HTMLElement {
    // Used by the card picker: pick the user's own schedule sensors when they exist,
    // otherwise the card shows a labelled example until a sensor is chosen.
    static getStubConfig(hass) {
      const config = { ...DEFAULTS };
      const svitlo = svitloSensors(hass);
      if (svitlo.length) {
        delete config.location;
        return { ...config, source: "svitlo", today_entity: svitlo[0] };
      }
      const { registry, candidates, isTomorrow } = scheduleSensors(hass);
      const today = candidates.find((id) => !isTomorrow(id));
      if (!today) {
        const yasno = yasnoSensors(hass);
        if (yasno.length) {
          delete config.location;
          return { ...config, source: "yasno", today_entity: yasno[0] };
        }
        const dtek = dtekCalendars(hass);
        if (dtek.length) {
          delete config.location;
          return { ...config, source: "dtek", today_entity: dtek[0] };
        }
        return config;
      }
      config.today_entity = today;
      const device = registry[today]?.device_id;
      const tomorrow = candidates.find((id) => isTomorrow(id) && (!device || registry[id]?.device_id === device)) ??
        candidates.find((id) => isTomorrow(id));
      if (tomorrow) config.tomorrow_entity = tomorrow;
      return config;
    }

    static getConfigElement() {
      return document.createElement(EDITOR_TAG);
    }

    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._view = cleanView(readStoredView());
      this._view.compact = readCompact() ?? this._view.compact;
      this._menu = null;
      this._selection = null;
      this._copied = false;
      this._onDocumentClick = (event) => {
        if (!this._menu && !this._selection && !Credits.isOpen(this)) return;
        if (event.composedPath().includes(this)) return;
        Credits.close(this);
        this._menu = null;
        this._clearSelection(false);
        this._render();
      };
      this._onFrame = (event) => {
        const value = event.detail === "off" ? "off" : "on";
        if (this._view.frame !== value) {
          this._view = { ...this._view, frame: value };
          this._cacheView();
        }
        this._render();
      };
      this._onStorage = (event) => {
        if (event.key === FRAME_KEY) this._render();
      };
      this._onKey = (event) => {
        if (event.key !== "Escape" || (!this._menu && !this._selection && !Credits.isOpen(this))) return;
        Credits.close(this);
        this._menu = null;
        this._clearSelection(false);
        this._render();
      };
    }

    setConfig(config) {
      if (!config) throw new Error("Некоректна конфігурація картки");
      this._config = { ...DEFAULTS, ...config };
      // The old default «Миколаїв» is only for Alerts cards; Svitlo names places by region.
      if (config.location === undefined && (sourceOf(config) !== "alerts" || config.rdn_source_id)) this._config.location = "";
      this._selection = null;
      this._update(true);
    }

    set hass(hass) {
      const first = !this._hass;
      this._hass = hass;
      if (first) this._loadUserView();
      const dark = Boolean(hass?.themes?.darkMode);
      const darkChanged = dark !== this._haDark;
      this._haDark = dark;
      if (!this._config) return;
      const states = hass?.states;
      let entitiesChanged = false;
      if (hasPlaces(this._config)) {
        const places = this._places();
        const ids = places.flatMap((place) => [place.profile, place.today, place.tomorrow, place.status, place.event, place.emergency,
          place.planned, place.probable, place.statusToday, place.statusTomorrow, place.updated,
          place.lastKnown, place.outage, place.notice, place.group]).concat(this._config.power_entity ?? []).filter(Boolean);
        const seen = this._seen ?? {};
        entitiesChanged = places.length !== this._placeCount || ids.some((id) => states?.[id] !== seen[id]);
        this._placeCount = places.length;
        this._seen = Object.fromEntries(ids.map((id) => [id, states?.[id]]));
      }
      if (darkChanged || entitiesChanged) {
        this._update(darkChanged || entitiesChanged);
      }
    }

    _frameOn() {
      return (readFrame() ?? this._view.frame ?? "on") !== "off";
    }

    connectedCallback() {
      window.addEventListener(FRAME_EVENT, this._onFrame);
      window.addEventListener("storage", this._onStorage);
      document.addEventListener("click", this._onDocumentClick, true);
      document.addEventListener("keydown", this._onKey);
      this._tick();
    }

    disconnectedCallback() {
      window.removeEventListener(FRAME_EVENT, this._onFrame);
      window.removeEventListener("storage", this._onStorage);
      document.removeEventListener("click", this._onDocumentClick, true);
      document.removeEventListener("keydown", this._onKey);
      clearTimeout(this._timer);
      clearTimeout(this._selectionTimer);
    }

    getCardSize() {
      if (this._view?.compact === "on") return 3;
      return this._config?.show_tomorrow === false ? 4 : 5;
    }

    getGridOptions() {
      return { columns: 12, rows: "auto", min_columns: 9 };
    }

    async _loadUserView() {
      try {
        const result = await this._hass.callWS({ type: "frontend/get_user_data", key: USER_DATA_KEY });
        const server = result?.value ? cleanView(result.value) : null;
        const localTime = this._view.saved_at || 0;
        if (server && (server.saved_at || 0) >= localTime) {
          this._view = { ...server, compact: readCompact() ?? this._view.compact };
          this._cacheView();
          if (readFrame() === null && result.value.frame) writeFrame(this._view.frame);
          this._update(true);
        } else if (localTime > (server?.saved_at || 0)) {
          // This device holds a newer choice than the server (an earlier save did not go through): keep it and send it again.
          this._pushView();
        }
      } catch (error) {
        // Older Home Assistant or no permission: the local copy is used.
      }
    }

    _cacheView() {
      try {
        localStorage.setItem(USER_DATA_KEY, JSON.stringify(this._view));
      } catch (error) {
        // Storage can be unavailable in private browsing.
      }
    }

    _saveView() {
      this._view = { ...this._view, saved_at: Date.now() };
      this._cacheView();
      this._pushView();
    }

    _pushView() {
      const { compact, ...shared } = this._view;
      this._hass?.callWS({ type: "frontend/set_user_data", key: USER_DATA_KEY, value: shared })
        .catch((error) => console.warn("[grafik-tehnik] Не вдалося зберегти вибір у Home Assistant:", error));
    }

    _tick() {
      this._update(false);
      this._timer = setTimeout(() => this._tick(), 60005 - Date.now() % 60000);
    }

    _update(force) {
      if (!this._config) return;
      const clock = kyivTime();
      const states = this._hass?.states;
      this._demo = !hasPlaces(this._config);
      const demo = this._demo ? this._demoStates(clock) : null;
      const active = this._activePlace();
      this._active = active;
      const todayEntity = demo ? demo.today : states?.[active.profile || active.today];
      const tomorrowEntity = demo ? demo.tomorrow : states?.[active.tomorrow];
      const changed = force || clock.date !== this._date ||
        todayEntity !== this._todayEntity || tomorrowEntity !== this._tomorrowEntity;

      if (changed) {
        if (this._date && clock.date !== this._date) this._selection = null;
        this._date = clock.date;
        this._todayEntity = todayEntity;
        this._tomorrowEntity = tomorrowEntity;
        this._readSchedules(clock);
        if (this._selection && !this._selectionStillValid()) this._selection = null;
      }
      if (changed || clock.text !== this._clockText) {
        this._clock = clock;
        this._clockText = clock.text;
        this._render();
      }
    }

    // All places of this card: the configured one first, then the YAML list or
    // every other service of the integration.
    _places() {
      const config = this._config;
      const hass = this._hass;
      const cacheKey = [config, hass?.entities, hass?.devices];
      if (hasLinks(config)) cacheKey.push(...rdnEntityIds(hass).map((id) => hass?.states?.[id]));
      if (this._placesCache && this._placesCache.key.length === cacheKey.length &&
        this._placesCache.key.every((value, i) => value === cacheKey[i])) {
        return this._placesCache.list;
      }
      const list = computePlaces(config, hass);
      this._placesCache = { key: cacheKey, list };
      return list;
    }

    _activePlace() {
      const config = this._config;
      if (!hasPlaces(config)) return { today: "", tomorrow: "", name: config.location };
      const places = this._places();
      return places.find((place) => place.key === this._view.place) ??
        places.find((place) => !place.link && place.today === this._view.place) ??
        // A choice saved before the place was linked to РДН is the sensor id: the linked place keeps it as its anchor.
        places.find((place) => place.link && place.today && place.today === this._view.place) ?? places[0] ??
        { today: config.today_entity, tomorrow: config.tomorrow_entity, name: config.location, source: sourceOf(config) };
    }

    // What is happening at this place right now: live, possible, planned or missing.
    _placeNow(place) {
      const power = this._powerNow(place);
      if (power !== null) {
        const scheduled = this._placeScheduled(place);
        if (!power && scheduled === "emergency") return "emergency";
        return power ? "live" : "planned";
      }
      return this._placeScheduled(place);
    }

    // The optional power sensor belongs to the first (main) place only.
    _powerNow(place) {
      if (this._demo || !this._config?.power_entity) return null;
      if (!place || place.key !== this._places()[0]?.key) return null;
      return powerState(this._hass, this._config.power_entity);
    }

    _placeScheduled(place) {
      if (place.key === this._active?.key && this._todayData) {
        if (this._todayData.emergency) return "emergency";
        return this._todayData.slots[Math.floor(this._clock.minutes / MINUTES_PER_SLOT)] ?? "missing";
      }
      return placeStateNow(this._hass, place, this._clock);
    }

    _placeLabel(place) {
      const states = this._hass?.states ?? {};
      if (place.link && (place.profile || !place.today)) return { name: place.name || "Профіль РДН", queue: "", lost: Boolean(place.lost) };
      const queue = placeQueue(states[place.today]) || placeQueue(states[place.event]) || placeQueue(states[place.status]) ||
        (place.source === "dtek" ? dtekQueue(this._hass, place) : "") ||
        (place.source === "yasno" ? yasnoQueue(String(states[place.today]?.attributes?.friendly_name ?? "").replace(/\s*electricity\s*$/i, "")) : "") ||
        (place.key === this._active?.key ? this._queue : "");
      if (place.name) return { name: place.name, queue, lost: Boolean(place.lost) };
      return { name: queue ? `Черга ${queue}` : "Без назви", queue: "" };
    }

    _placeMenuMarkup(places) {
      return `<div class="pop tmr place" role="menu" aria-label="Населений пункт">
        <div class="title">Населений пункт</div>
        ${places.map((place) => {
          const on = place.key === this._active.key;
          const { name, queue, lost } = this._placeLabel(place);
          return `<button type="button" class="mi${on ? " on" : ""}" role="menuitemradio" aria-checked="${on}" data-place="${escapeHtml(place.key)}">` +
            `${bulb(this._placeNow(place))}<span class="pname">${escapeHtml(name)}${queue ? ` <em>· черга ${escapeHtml(queue)}</em>` : ""}` +
            `${lost ? ' <em class="lost">· зв\'язок із РДН втрачено</em>' : ""}</span>${icon("check", "ck")}</button>`;
        }).join("")}
      </div>`;
    }

    // Yasno keeps the day only in its calendars: ask Home Assistant for the events
    // of today and tomorrow, again when anything of the place changes or every 15 minutes.
    _yasnoEvents(place, clock) {
      const states = this._hass?.states ?? {};
      const key = [place.planned, place.probable, place.lastKnown].map((id) => `${id}:${states[id]?.state}:${states[id]?.attributes?.start_time ?? ""}`)
        .concat(states[place.updated]?.state ?? "", states[place.statusToday]?.state ?? "", states[place.statusTomorrow]?.state ?? "",
          states[place.outage]?.state ?? "", states[place.notice]?.state ?? "",
          clock.date, Math.floor(clock.minutes / 15)).join("|");
      this._yasnoCache ??= {};
      const entry = this._yasnoCache[place.today];
      if (entry?.key !== key && !entry?.loading && this._hass?.callApi) {
        const loading = { key, loading: true, data: entry?.data ?? null };
        this._yasnoCache[place.today] = loading;
        const start = new Date(Date.now() - 36 * 3600e3).toISOString();
        const end = new Date(Date.now() + 60 * 3600e3).toISOString();
        let failed = false;
        const fetch = (id) => id
          ? this._hass.callApi("GET", `calendars/${id}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`)
            .catch(() => { failed = true; return []; })
          : Promise.resolve([]);
        Promise.all([fetch(place.planned), fetch(place.probable), fetch(place.lastKnown)]).then(([planned, probable, lastKnown]) => {
          if (failed) {
            // Never show «no outages» for a failed request: say so and try again in a minute.
            this._yasnoCache[place.today] = { key, data: { error: true } };
            setTimeout(() => {
              if (!this._yasnoCache?.[place.today]?.data?.error) return;
              delete this._yasnoCache[place.today];
              if (this._active?.today === place.today) this._update(true);
            }, 60000);
          } else {
            this._yasnoCache[place.today] = { key, data: { planned: planned ?? [], probable: probable ?? [], lastKnown: lastKnown ?? [] } };
          }
          if (this._active?.today === place.today) this._update(true);
        });
      }
      return this._yasnoCache[place.today]?.data ?? null;
    }

    // Example schedule shown only while no sensor is configured (card picker preview).
    _demoStates(clock) {
      if (this._demoCache?.date === clock.date) return this._demoCache;
      const period = (start, end) => ({ start, end });
      this._demoCache = {
        date: clock.date,
        today: { state: "on", attributes: {
          date: clock.date, schedule_status: "published",
          planned_periods: [period("18:30", "22:00")],
          possible_periods: [period("07:30", "11:00"), period("18:00", "18:30"), period("22:00", "22:30")],
        } },
        tomorrow: { state: "on", attributes: {
          date: clock.tomorrow, schedule_status: "published",
          planned_periods: [period("02:00", "05:30"), period("12:00", "15:30")],
          possible_periods: [period("05:30", "06:00"), period("15:30", "16:00")],
        } },
      };
      return this._demoCache;
    }

    _readSchedules(clock) {
      if (!this._demo && this._active.link) {
        const active = this._active;
        this._queue = "";
        if (active.profile) {
          const attrs = this._hass?.states?.[active.profile]?.attributes ?? {};
          this._todayData = modelDay(attrs.today, clock.date);
          this._tomorrowData = modelDay(attrs.tomorrow, clock.tomorrow);
          return;
        }
        if (active.loading || !active.today || active.unsupported) {
          const note = active.loading ? "Завантаження профілю РДН…" : "Профіль РДН не знайдено";
          this._todayData = missingDay(note);
          this._tomorrowData = missingDay(note);
          return;
        }
        // Profile lost but its last bindings are known: read them as before, with a warning.
      }
      if (!this._demo) {
        const anchor = this._hass?.states?.[this._active.today];
        if (this._hass?.states && (!anchor || anchor.state === "unavailable")) {
          const note = anchor ? "Інтеграція недоступна" : "Сенсор не знайдено";
          this._todayData = missingDay(note);
          this._tomorrowData = missingDay(note);
          return;
        }
      }
      if (!this._demo && this._active.source === "dtek") {
        const states = this._hass?.states ?? {};
        const cache = this._yasnoEvents(this._active, clock);
        this._todayData = dtekDay(states[this._active.statusToday]?.state, cache, clock.date, dtekEmergency(this._hass, this._active));
        this._tomorrowData = dtekDay(states[this._active.statusTomorrow]?.state, cache, clock.tomorrow, false);
        this._queue = dtekQueue(this._hass, this._active);
        return;
      }
      if (!this._demo && this._active.source === "yasno") {
        const states = this._hass?.states ?? {};
        const cache = this._yasnoEvents(this._active, clock);
        this._todayData = yasnoDay(states[this._active.statusToday]?.state, cache, clock.date);
        this._tomorrowData = yasnoDay(states[this._active.statusTomorrow]?.state, cache, clock.tomorrow);
        this._queue = yasnoQueue(String(states[this._active.today]?.attributes?.friendly_name ?? "").replace(/\s*electricity\s*$/i, ""));
        return;
      }
      if (!this._demo && this._active.source === "svitlo") {
        const attrs = this._todayEntity?.attributes ?? {};
        const unavailable = !this._todayEntity || this._todayEntity.state === "unavailable";
        this._todayData = halfDay(attrs.today_48half, unavailable ? "Сутність недоступна" : "Немає даних");
        this._tomorrowData = halfDay(attrs.tomorrow_48half, "Графік ще не опубліковано");
        if (this._hass?.states?.[this._active.emergency]?.state === "on") {
          const base = this._todayData.published ? this._todayData : missingDay("Аварійні відключення · графіка немає");
          this._todayData = { ...base, emergency: true };
        }
        this._queue = placeQueue(this._todayEntity);
        return;
      }
      const todayAttrs = this._todayEntity?.attributes;
      const tomorrowAttrs = this._tomorrowEntity?.attributes;
      const differentQueue = ["queue", "operator", "area"].some((key) =>
        todayAttrs?.[key] != null && tomorrowAttrs?.[key] != null &&
        String(todayAttrs[key]) !== String(tomorrowAttrs[key]));

      // A published tomorrow can become today before the integration rolls over.
      const rolledOver = !differentQueue && todayAttrs?.date === clock.yesterday &&
        tomorrowAttrs?.date === clock.date;
      const todayId = this._demo ? "demo.today" : this._active.today;
      const tomorrowId = this._demo ? "demo.tomorrow" : this._active.tomorrow;
      this._todayData = rolledOver
        ? readDay(tomorrowId, this._tomorrowEntity, clock.date)
        : readDay(todayId, this._todayEntity, clock.date);
      this._tomorrowData = differentQueue
        ? missingDay("Оберіть графік тієї самої черги")
        : rolledOver
          ? missingDay("Графік ще не опубліковано")
          : readDay(tomorrowId, this._tomorrowEntity, clock.tomorrow);

      if (!this._demo) {
        const states = this._hass?.states ?? {};
        const statusEntity = states[this._active.status];
        const eventEntity = states[this._active.event];
        this._todayData = withEmergency(this._todayData, statusEntity, eventEntity, "today", clock.date);
        this._tomorrowData = withEmergency(this._tomorrowData, statusEntity, eventEntity, "tomorrow", clock.tomorrow);
      }

      const siblingAttrs = this._demo ? {} : (this._hass?.states?.[this._active.event]?.attributes ??
        this._hass?.states?.[this._active.status]?.attributes ?? {});
      const rawQueue = todayAttrs?.queue ?? tomorrowAttrs?.queue ?? siblingAttrs.queue;
      this._queue = rawQueue == null ? "" : String(rawQueue).trim().replace(/^черга\s+/iu, "");
    }

    _selectionStillValid() {
      const { day, index, a, b, kind } = this._selection;
      if (this._selection.hint) return true;
      const data = day === "today" ? this._todayData : this._tomorrowData;
      if (!data.published) return index === -1;
      const segment = daySegments(data)[index];
      return Boolean(segment && segment.a === a && segment.b === b && segment.kind === kind);
    }

    _clearSelection(render = true) {
      clearTimeout(this._selectionTimer);
      if (!this._selection) return;
      this._selection = null;
      if (render) this._render();
    }

    _mode() {
      if (this._view.theme === "light" || this._view.theme === "dark") return this._view.theme;
      if (this._hass?.themes?.darkMode != null) return this._hass.themes.darkMode ? "dark" : "light";
      return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }

    _cssVars() {
      const mode = this._mode();
      const palette = PALETTES[this._view.palette];
      const colors = { ...MODE_VARS[mode], ...palette[mode] };
      colors.plan = palette.shades[mode].dark;
      Object.assign(colors, palette.frame);
      return Object.entries(colors).map(([key, value]) => `--${key}:${value}`).join(";");
    }

    _barMarkup(dayKey, day, isToday) {
      const shape = this._view.shape;
      const segments = day.published ? daySegments(day) : [{ a: 0, b: 24, kind: "missing" }];
      const nowHours = isToday ? this._clock.minutes / 60 : 0;
      const segment = ({ a, b, kind }, left, width, ticks = true) => {
        let html = `<div class="seg k-${kind}" style="left:${left};width:${width}">`;
        if (ticks) {
          for (let hour = Math.floor(a) + 1; hour < b; hour++) {
            html += `<div class="tick" style="left:${((hour - a) / (b - a)) * 100}%"></div>`;
          }
        }
        return `${html}</div>`;
      };
      const past = (from, width) => (isToday && day.published && nowHours > from)
        ? `<div class="past" style="width:${Math.min(1, (nowHours - from) / width) * 100}%"></div>` : "";

      let html = "";
      if (shape === "pills") {
        for (const group of pillGroups(segments)) {
          const width = group.b - group.a;
          html += `<div class="pill ${group.side}" style="left:calc(${pct(group.a)} + 2px);width:calc(${pct(width)} - 4px)">`;
          for (const item of group.items) {
            html += segment(item, `${((item.a - group.a) / width) * 100}%`, `${((item.b - item.a) / width) * 100}%`);
          }
          html += `${past(group.a, width)}</div>`;
        }
      } else if (shape === "cubes") {
        const inner = segments.map((item) => segment(item, pct(item.a), pct(item.b - item.a), false)).join("") +
          (isToday && day.published ? `<div class="past" style="width:${pct(nowHours)}"></div>` : "");
        for (let hour = 0; hour < 24; hour++) {
          html += `<div class="cube" style="left:calc(${pct(hour)} + 1.5px);width:calc(${pct(1)} - 3px)">` +
            `<div class="cube-inner" style="left:calc(-100cqw * ${hour} / 24 - 1.5px)">${inner}</div></div>`;
        }
      } else {
        html += segments.map((item) => segment(item, pct(item.a), pct(item.b - item.a))).join("");
        html += isToday && day.published ? `<div class="past" style="width:${pct(nowHours)}"></div>` : "";
      }

      const selection = this._selection;
      if (selection?.day === dayKey && selection.index >= 0) {
        html += `<div class="selbox" style="left:${pct(selection.a)};width:${pct(selection.b - selection.a)}"></div>`;
      }
      if (!day.published) html += `<div class="empty">${escapeHtml(day.note)}</div>`;
      const label = describeDay(isToday ? "Сьогодні" : "Завтра", day);
      return `<div class="bar ${shape}${day.emergency ? " em" : ""}" data-day="${dayKey}" role="button" tabindex="0" aria-label="${escapeHtml(label)}">${html}</div>`;
    }

    // Hours where an outage starts or ends are a bit larger; the rest is quieter.
    _labelsMarkup(day) {
      const junctions = new Set();
      if (day?.published) {
        for (let hour = 1; hour < 24; hour++) {
          // A planned outage starts or ends here, or the whole outage strip
          // (planned plus possible) does: e.g. planned until 6:30, possible until 7:00.
          const before = day.slots[hour * 2 - 1];
          const after = day.slots[hour * 2];
          const planned = (slot) => slot === "planned";
          const outage = (slot) => slot === "planned" || slot === "possible";
          if (planned(before) !== planned(after) || outage(before) !== outage(after)) junctions.add(hour);
        }
      }
      const quiet = junctions.size > 0;
      let html = '<div class="labels" aria-hidden="true">';
      for (let hour = 1; hour <= 24; hour++) {
        const near = junctions.has(hour - 1) || junctions.has(hour + 1);
        const nearPair = (junctions.has(hour + 1) && junctions.has(hour + 2)) || (junctions.has(hour - 1) && junctions.has(hour - 2));
        const pair = junctions.has(hour + 1) ? " jl" : junctions.has(hour - 1) ? " jr" : "";
        const cls = junctions.has(hour) ? `j${pair}` : `${hour % 2 ? "odd" : ""}${quiet ? " q" : ""}${near ? " nj" : ""}${nearPair ? " njp" : ""}`.trim();
        html += `<span class="${cls}" style="left:${pct(hour)}">${hour}</span>`;
      }
      return `${html}</div>`;
    }

    // Short yellow note on the right of a day title: the tapped period, or (after a
    // tap on «Сьогодні») the next planned outage. Emergency notes stay orange.
    _dayNote(dayKey) {
      const data = dayKey === "today" ? this._todayData : this._tomorrowData;
      const selection = this._selection?.day === dayKey ? this._selection : null;
      if (selection?.hint === 2) return `<span class="dnote sel">${escapeHtml(this._statsText())}</span>`;
      if (selection?.hint) {
        const next = plannedSummary(this._todayData, this._tomorrowData, this._clock.minutes);
        if (!next.time) {
          const label = !this._todayData.published && !this._tomorrowData.published ? "Графіка ще немає" : "Більше відключень немає";
          return `<span class="dnote sel">${label}</span>`;
        }
        const head = next.label.endsWith("зараз") ? "Зараз" : next.label.includes("завтра") ? "Завтра" : "Наступне";
        // Short countdown: whole hours from 3 h on, so the note fits a narrow card.
        const short = next.countdown.replace(/^до кінця /, "ще ").replace(/^через /, "за ")
          .replace(/^(\S+ )(\d+) год \d+ хв$/, (all, word, hours) => Number(hours) >= 3 ? `${word}${hours} год` : all);
        return `<span class="dnote sel">${head} ${next.time.replace(" завтра", "")}${short ? ` · ${short}` : ""}</span>`;
      }
      if (selection) {
        if (selection.index < 0) return `<span class="dnote sel">${escapeHtml(data.note)}</span>`;
        return `<span class="dnote sel">${SLOT_SHORT[selection.kind]} ${formatSlot(selection.a * 2)}–${formatSlot(selection.b * 2)}</span>`;
      }
      if (dayKey === "today" && this._active?.link && this._active.lost) return '<span class="dnote emnote">зв\'язок із РДН втрачено</span>';
      if (data.emergency) {
        const text = data.reference ? "ГАВ · останній відомий графік" : data.published ? "за графіком · діють ГАВ" : "діють ГАВ";
        return `<span class="dnote emnote">${text}</span>`;
      }
      if (data.quality) return `<span class="dnote">${QUALITY_LABEL[data.quality]}</span>`;
      if (data.probableOnly) return '<span class="dnote">ймовірні — смугами</span>';
      if (dayKey === "today" && data.published) {
        const power = this._powerNow(this._active);
        const slot = data.slots[Math.floor(this._clock.minutes / MINUTES_PER_SLOT)];
        if (power === true && slot === "planned") return '<span class="dnote sel">фактично: світло є</span>';
        if (power === false && slot === "live") return '<span class="dnote sel">фактично: світла немає</span>';
      }
      return "";
    }

    // Second tap on «Сьогодні»: hours without power today and when the schedule was updated.
    _statsText() {
      const data = this._todayData;
      const parts = [];
      if (data.published) {
        const hours = (kind) => data.slots.filter((slot) => slot === kind).length / 2;
        const fmt = (value) => String(value).replace(".", ",");
        const planned = hours("planned");
        const possible = hours("possible");
        parts.push(planned ? `без світла ${fmt(planned)} год${possible ? ` (+${fmt(possible)})` : ""}` : possible ? `можливо ${fmt(possible)} год` : "без відключень");
      } else {
        parts.push("графіка немає");
      }
      let updated = this._demo ? null : this._active.profile ? (data.updated ? new Date(data.updated) : null) : updatedAt(this._hass, this._active);
      if (updated && Number.isNaN(updated.getTime())) updated = null;
      if (updated) {
        const kyiv = kyivParts(updated);
        const time = `${String(Math.floor(kyiv.minutes / 60)).padStart(2, "0")}:${String(kyiv.minutes % 60).padStart(2, "0")}`;
        parts.push(`оновл. ${kyiv.date === this._clock.date ? time : `${kyiv.date.slice(8, 10)}.${kyiv.date.slice(5, 7)} ${time}`}`);
      }
      return parts.join(" · ");
    }

    _segmented(key, options, current = this._view[key]) {
      return `<div class="seg-group" role="group">${options.map(([value, label]) =>
        `<button type="button" data-view="${key}" data-value="${value}" class="${current === value ? "on" : ""}" aria-pressed="${current === value}">${label}</button>`).join("")}</div>`;
    }

    _settingsMarkup() {
      const mode = this._mode();
      const dots = (name) => {
        const colors = PALETTES[name][mode];
        return `<span class="dots" aria-hidden="true"><b style="background:${colors.live}"></b>` +
          `<b style="background:repeating-linear-gradient(135deg,${colors.pos} 0 1.5px,${colors.posS} 1.5px 3px)"></b>` +
          `<b style="background:${PALETTES[name].shades[mode].dark}"></b></span>`;
      };
      return `<div class="pop settings" role="dialog" aria-label="Налаштування картки">
        <div class="row"><div class="title">Вигляд</div>${this._segmented("shape", [["band", "Смуга"], ["pills", "Пігулки"], ["cubes", "Кубики"]])}</div>
        <div class="row"><div class="title">Палітра</div>${this._segmented("palette", [["olive", `${dots("olive")}Олива`], ["graphite", `${dots("graphite")}Графіт`]])}</div>
        <div class="row"><div class="title">Тема</div>${this._segmented("theme", [["auto", "Авто"], ["light", "Світла"], ["dark", "Темна"]])}</div>
        <div class="row"><div class="title">Рамка</div>${this._segmented("frame", [["on", "Увімк"], ["off", "Вимк"]], this._frameOn() ? "on" : "off")}</div>
        <div class="sep"></div>
        <div class="row"><div class="title">Підтримка</div>${this._segmented("support", [["show", `${icon("heart")}Показати`], ["hide", "Сховати"]])}</div>
      </div>`;
    }

    _switcherMarkup(places, compact = false) {
      const open = this._menu === "place";
      const { name, queue } = this._placeLabel(this._active);
      return `<span class="tanchor place-anchor"><button type="button" class="place-btn${open ? " open" : ""}" data-action="place" aria-haspopup="menu" aria-expanded="${open}" aria-label="Населений пункт: ${escapeHtml(name)}. Змінити">` +
        `${bulb(this._placeNow(this._active))}<span class="pbig">${escapeHtml(name)}</span>` +
        `${queue && !compact ? `<span class="psmall">черга ${escapeHtml(queue)}</span>` : ""}${icon("chevron", "chev")}</button>` +
        `${open ? this._placeMenuMarkup(places) : ""}</span>`;
    }

    _tomorrowVisible() {
      const mode = this._view.tomorrow;
      return mode === "show" || (mode === "auto" && !!this._tomorrowData?.published && !this._tomorrowData?.probableOnly);
    }

    _tomorrowMenuMarkup() {
      const item = (value, iconName, title, note) => {
        const on = this._view.tomorrow === value;
        return `<button type="button" class="mi${on ? " on" : ""}" role="menuitemradio" aria-checked="${on}" data-view="tomorrow" data-value="${value}">` +
          `${icon(iconName)}<span>${title}${note ? `<small>${note}</small>` : ""}</span>${icon("check", "ck")}</button>`;
      };
      return `<div class="pop tmr" role="menu" aria-label="Графік на завтра">
        <div class="title">Графік на завтра</div>
        ${item("show", "eye", "Показувати завжди", "")}
        ${item("hide", "eyeOff", "Сховати", "поки не увімкнете знову")}
        ${item("auto", "auto", "Авто", "ховати, коли графіка немає")}
      </div>`;
    }

    _supportMarkup() {
      return `<div class="pop support" role="dialog" aria-label="Підтримати автора">
        <div class="sup-top"><div><div class="sup-title">Підтримати автора</div>
          <div class="sup-version">Графік відключень · ${VERSION} · ТЕХНіКА</div></div>
          <button type="button" class="ib small" data-action="close" aria-label="Закрити">${icon("close")}</button></div>
        <div class="sup-row">
          <a href="${SUPPORT.jar}" target="_blank" rel="noopener noreferrer" aria-label="Відкрити банку monobank">
            <svg class="qr" viewBox="0 0 ${SUPPORT.qrSize} ${SUPPORT.qrSize}" shape-rendering="crispEdges" role="img" aria-label="QR-код банки H-Auto та ТЕХНіКА">
              <rect width="${SUPPORT.qrSize}" height="${SUPPORT.qrSize}" fill="#ffffff"/><path fill="#000000" d="${SUPPORT.qrPath}"/></svg></a>
          <div class="sup-info"><b>Банка H-Auto та ТЕХНіКА</b>Ціль: ${SUPPORT.goal}
            <div class="card-no"><span>${SUPPORT.card}</span>
              <button type="button" class="copy" data-action="copy" aria-label="Скопіювати номер картки">${icon(this._copied ? "check" : "copy")}</button></div></div>
        </div>
        <div class="sup-links">
          <a class="mono" href="${SUPPORT.jar}" target="_blank" rel="noopener noreferrer">${icon("heart")}Банка monobank</a>
          <a class="yt" href="${SUPPORT.channel}" target="_blank" rel="noopener noreferrer">${icon("youtube")}Канал YouTube</a>
        </div>
        <div class="thumbs">${VIDEOS.map(({ url, title, img }) =>
          `<a href="${url}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(title)}"><img src="${img}" alt="${escapeHtml(title)}" width="320" height="180" loading="lazy" decoding="async"></a>`).join("")}</div>
      </div>`;
    }

    _render() {
      if (!this._config || !this._todayData || !this._clock) return;
      const config = this._config;
      const showSupport = this._view.support === "show";
      if (!showSupport && this._menu === "support") this._menu = null;
      const places = this._demo ? [] : this._places();
      const multi = places.length > 1;
      if (!multi && this._menu === "place") this._menu = null;
      const location = this._demo ? "приклад" :
        [this._active?.name || config.location, this._queue && `черга ${this._queue}`].filter(Boolean).join(" · ");
      const nowLeft = pct(this._clock.minutes / 60);
      const compact = this._view.compact === "on";
      if (compact && this._selection) {
        clearTimeout(this._selectionTimer);
        this._selection = null;
      }

      const tomorrowOn = config.show_tomorrow !== false;
      const tomorrowMode = this._view.tomorrow;
      const tomorrowShown = tomorrowOn && this._tomorrowVisible();
      if (!tomorrowShown && this._selection?.day === "tomorrow") {
        clearTimeout(this._selectionTimer);
        this._selection = null;
      }
      if (!tomorrowOn && this._menu === "tmr") this._menu = null;
      const zone = (last) => last ? ' cr-zone" data-cr="zone' : "";
      const hintOn = !!this._selection?.hint;
      const todayMarkup = `<section class="day today"><div class="day-head">
        <h3><button type="button" class="dname" data-action="next" aria-pressed="${hintOn}" aria-label="Сьогодні. Показати наступне планове відключення">Сьогодні</button></h3>
        <span class="dfill${zone(!tomorrowOn)}">${this._dayNote("today")}</span></div><div class="timeline">
        ${this._barMarkup("today", this._todayData, true)}
        <div class="now" style="left:${nowLeft}"></div><time class="clock" style="left:clamp(22px, ${nowLeft}, calc(100% - 22px))">${this._clock.text}</time>
        ${this._labelsMarkup(this._todayData)}</div></section>`;
      const tmrOpen = this._menu === "tmr";
      const eyeIcon = tomorrowMode === "show" ? icon("eye")
        : tomorrowMode === "hide" ? icon("eyeOff") : `<span class="eyeA">${icon("eye")}<b>A</b></span>`;
      const eyeLabel = { show: "показувати завжди", hide: "сховано", auto: "авто" }[tomorrowMode] ?? "";
      const eyeButton = `<span class="tanchor"><button type="button" class="eyeb ${tomorrowMode}${tmrOpen ? " open" : ""}" data-action="tmr" aria-haspopup="menu" aria-expanded="${tmrOpen}" aria-label="Графік на завтра: ${eyeLabel}. Змінити">${eyeIcon}</button>${tmrOpen ? this._tomorrowMenuMarkup() : ""}</span>`;
      const tomorrowMarkup = !tomorrowOn ? "" :
        `<section class="day tomorrow"><div class="day-head"><h3>Завтра</h3>${eyeButton}
        <span class="dfill${zone(true)}">${tomorrowShown ? this._dayNote("tomorrow") : ""}</span></div>
        ${tomorrowShown ? `<div class="timeline">${this._barMarkup("tomorrow", this._tomorrowData, false)}${this._labelsMarkup(this._tomorrowData)}</div>` : ""}</section>`;

      const foldButton = `<button type="button" class="ib fold" data-view="compact" data-value="${compact ? "off" : "on"}" aria-label="${compact ? "Розгорнути картку" : "Згорнути картку"}">${icon(compact ? "unfold" : "fold")}</button>`;
      const buttons = `${foldButton}
            ${showSupport ? `<button type="button" class="ib heart${this._menu === "support" ? " open" : ""}" data-action="support" aria-label="Підтримати автора" aria-expanded="${this._menu === "support"}">${icon("heart")}</button>` : ""}
            <button type="button" class="ib${this._menu === "settings" ? " open" : ""}" data-action="settings" aria-label="Налаштування картки" aria-expanded="${this._menu === "settings"}">${icon("cog")}</button>`;
      let body;
      if (compact) {
        const name = this._demo ? "приклад" : (this._active?.name || config.location || config.title);
        const head = multi ? this._switcherMarkup(places, true)
          : `<span class="cname">${this._demo ? "" : bulb(this._placeNow(this._active))}<span class="pbig">${escapeHtml(name)}</span></span>`;
        const tomorrowBar = tomorrowOn && this._tomorrowData?.published && !this._tomorrowData?.probableOnly
          ? `<div class="timeline ctmr">${this._barMarkup("tomorrow", this._tomorrowData, false)}</div>` : "";
        body = `<header class="compact-head">${head}<span class="hsp cr-zone" data-cr="zone"></span>${buttons}</header>
          <section class="day today"><div class="timeline">
            ${this._barMarkup("today", this._todayData, true)}
            <div class="now" style="left:${nowLeft}"></div><time class="clock" style="left:clamp(22px, ${nowLeft}, calc(100% - 22px))">${this._clock.text}</time>
            ${this._labelsMarkup(this._todayData)}</div>${tomorrowBar}</section>`;
      } else {
        body = `<header>
            ${multi ? this._switcherMarkup(places) : `<h2>${escapeHtml(config.title)}</h2>
            ${location ? `<span class="location">${escapeHtml(location)}</span>` : ""}`}
            ${buttons}
          </header>
          ${todayMarkup}
          ${tomorrowMarkup}`;
      }
      this.shadowRoot.innerHTML = `<style>${STYLES}${Credits.css}</style>
        <ha-card class="${this._frameOn() ? "framed" : "flat"}${compact ? " compact" : ""}" style="${this._cssVars()}"><div class="screen">
          ${body}
          ${this._menu === "settings" ? this._settingsMarkup() : ""}
          ${this._menu === "support" ? this._supportMarkup() : ""}
          ${Credits.markup(this, VERSION)}
        </div></ha-card>`;
      this._bind();
    }

    // The card is short now: while a menu or panel is open, let the screen grow
    // so the popup stays inside the card instead of spilling over the next card.
    _fitPopups() {
      const root = this.shadowRoot;
      const screen = root.querySelector(".screen");
      const pops = [...root.querySelectorAll(".pop, .cr-pop")];
      if (!screen || !pops.length) return;
      const box = screen.getBoundingClientRect();
      if (!box.height) return;
      let extra = 0;
      for (const pop of pops) {
        const rect = pop.getBoundingClientRect();
        extra = Math.max(extra, rect.bottom - box.bottom + 10, box.top - rect.top + 10);
      }
      if (extra > 0) screen.style.minHeight = `${Math.ceil(box.height + extra)}px`;
    }

    _bind() {
      const root = this.shadowRoot;
      this._fitPopups();
      const card = root.querySelector("ha-card");
      card.addEventListener("click", (event) => this._onCardClick(event));
      root.querySelectorAll(".bar").forEach((bar) => {
        bar.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          const rect = bar.getBoundingClientRect();
          this._selectAt(bar.dataset.day, rect.left + rect.width * (this._clock.minutes / MINUTES_PER_DAY), rect);
        });
      });
    }

    _onCardClick(event) {
      if (Credits.onClick(this, event, () => this._render())) return;
      const target = event.target;
      const action = target.closest("[data-action]")?.dataset.action;
      const viewButton = target.closest("[data-view]");
      const insidePop = target.closest(".pop");

      if (viewButton) {
        this._view = { ...this._view, [viewButton.dataset.view]: viewButton.dataset.value };
        if (viewButton.dataset.view === "tomorrow" || viewButton.dataset.view === "compact") this._menu = null;
        if (viewButton.dataset.view === "compact") {
          this._clearSelection(false);
          writeCompact(viewButton.dataset.value);
        }
        if (viewButton.dataset.view === "frame") writeFrame(viewButton.dataset.value);
        this._saveView();
        this._render();
        return;
      }
      const placeButton = target.closest("[data-place]");
      if (placeButton) {
        this._view = { ...this._view, place: placeButton.dataset.place };
        this._menu = null;
        this._selection = null;
        clearTimeout(this._selectionTimer);
        this._saveView();
        this._update(true);
        return;
      }
      if (action === "settings" || action === "support" || action === "tmr" || action === "place") {
        Credits.close(this);
        this._menu = this._menu === action ? null : action;
        this._clearSelection(false);
        this._render();
        return;
      }
      if (action === "next") {
        if (this._menu) this._menu = null;
        const step = this._selection?.hint ? (this._selection.hint === 2 ? 0 : 2) : 1;
        clearTimeout(this._selectionTimer);
        this._selection = step ? { day: "today", index: -2, hint: step } : null;
        if (this._selection) this._selectionTimer = setTimeout(() => this._clearSelection(), SELECTION_TIMEOUT);
        this._render();
        return;
      }
      if (action === "close") {
        this._menu = null;
        this._render();
        return;
      }
      if (action === "copy") {
        this._copyCard();
        return;
      }
      if (insidePop) return;
      if (this._menu) {
        this._menu = null;
        this._render();
        return;
      }
      const bar = target.closest(".bar");
      if (bar) {
        this._selectAt(bar.dataset.day, event.clientX, bar.getBoundingClientRect());
        return;
      }
      this._clearSelection();
    }

    _selectAt(dayKey, clientX, rect) {
      if (this._view.compact === "on") return;
      const day = dayKey === "today" ? this._todayData : this._tomorrowData;
      let next;
      if (!day.published) {
        next = { day: dayKey, index: -1 };
      } else {
        const hours = Math.min(23.999, Math.max(0, ((clientX - rect.left) / rect.width) * 24));
        const segments = daySegments(day);
        const index = segments.findIndex(({ a, b }) => hours >= a && hours < b);
        if (index < 0) return;
        next = { day: dayKey, index, ...segments[index] };
      }
      const same = this._selection && this._selection.day === next.day && this._selection.index === next.index;
      clearTimeout(this._selectionTimer);
      this._selection = same ? null : next;
      if (this._selection) {
        this._selectionTimer = setTimeout(() => this._clearSelection(), SELECTION_TIMEOUT);
      }
      this._render();
    }

    async _copyCard() {
      const text = SUPPORT.card.replace(/\s/g, "");
      let copied = false;
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (error) {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        try { copied = document.execCommand("copy"); } catch (fallbackError) { copied = false; }
        area.remove();
      }
      if (!copied) return;
      this._copied = true;
      this._render();
      setTimeout(() => {
        this._copied = false;
        if (this._menu === "support") this._render();
      }, 1500);
    }
  }

  // ---------------------------------------------------------------------------
  // Visual editor: places (auto / manual) and display switches.
  // Own fields instead of ha-form, so blocks can be added and reordered.
  // ---------------------------------------------------------------------------
  const ED_ICONS = {
    pin: "M12 11.5A2.5 2.5 0 0 1 9.5 9 2.5 2.5 0 0 1 12 6.5 2.5 2.5 0 0 1 14.5 9a2.5 2.5 0 0 1-2.5 2.5M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7",
    auto: ICONS.auto,
    hand: "M10 9a1 1 0 0 1 1-1 1 1 0 0 1 1 1v4.47l1.21.13 4.94 2.19c.53.24.85.77.85 1.35v4.36c-.03.82-.68 1.47-1.5 1.5H11c-.38 0-.74-.15-1-.43l-4.9-4.2.74-.77c.19-.21.46-.32.74-.32h.22L10 19zm1-4a4 4 0 0 1 4 4c0 1.5-.8 2.77-2 3.46v-1.22c.61-.55 1-1.35 1-2.24a3 3 0 0 0-3-3 3 3 0 0 0-3 3c0 .89.39 1.69 1 2.24v1.22C7.8 11.77 7 10.5 7 9a4 4 0 0 1 4-4",
    up: "M13 20h-2V8l-5.5 5.5-1.42-1.42L12 4.16l7.92 7.92-1.42 1.42L13 8z",
    down: "M11 4h2v12l5.5-5.5 1.42 1.42L12 19.84l-7.92-7.92L5.5 10.5 11 16z",
    trash: "M19 4h-3.5l-1-1h-5l-1 1H5v2h14M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6z",
    plus: "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z",
    cal: "M15 13h1.5v2.82l2.44 1.41-.75 1.3L15 16.69zm4-5H5v11h4.67c-.43-.91-.67-1.93-.67-3a7 7 0 0 1 7-7c1.07 0 2.09.24 3 .67zM5 21c-1.11 0-2-.9-2-2V5c0-1.11.89-2 2-2h1V1h2v2h8V1h2v2h1a2 2 0 0 1 2 2v6.1c1.24 1.26 2 2.99 2 4.9a7 7 0 0 1-7 7c-1.91 0-3.64-.76-4.9-2zm11-9.85A4.85 4.85 0 0 0 11.15 16c0 2.68 2.17 4.85 4.85 4.85A4.85 4.85 0 0 0 20.85 16c0-2.68-2.17-4.85-4.85-4.85",
    info: "M13 9h-2V7h2m0 10h-2v-6h2m-1-9A10 10 0 0 0 2 12a10 10 0 0 0 10 10 10 10 0 0 0 10-10A10 10 0 0 0 12 2",
    chevron: ICONS.chevron,
    link: "M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 0 0-5 5 5 5 0 0 0 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1M8 13h8v-2H8zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 0 0 5-5 5 5 0 0 0-5-5",
  };
  const edIcon = (name, cls = "") =>
    `<svg class="ei ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ED_ICONS[name]}"/></svg>`;

  const EDITOR_PALETTE = {
    dark: { text: "#e3e3e3", q: "#9e9e9e", fld: "#232323", brd: "#5a5a5a", line: "#363636", block: "#202020",
      acc: "#ffcc1f", accText: "#ffcc1f", accSoft: "rgba(255,204,31,.16)", ph: "#7c7c7c", hover: "rgba(255,255,255,.08)",
      em: "#ff8a50", emSoft: "rgba(255,138,80,.14)",
      live: "#ffcc1f", pos: "#ffcc1f", posS: "#b08a14", off: "#4a4a4a", glow: "rgba(255,204,31,.55)", bulbEdge: "#a3ad95", quiet: "#9e9e9e" },
    light: { text: "#1f1f1f", q: "#666666", fld: "#ffffff", brd: "#b8b8b8", line: "#e3e3e3", block: "#f6f6f4",
      acc: "#e0a800", accText: "#7a5a00", accSoft: "rgba(255,194,14,.2)", ph: "#9a9a9a", hover: "rgba(0,0,0,.06)",
      em: "#c2410c", emSoft: "rgba(234,88,12,.12)",
      live: "#ffc20e", pos: "#ffc20e", posS: "#b08300", off: "#d0d0d0", glow: "rgba(255,170,0,.45)", bulbEdge: "rgba(0,0,0,.35)", quiet: "#666666" },
  };

  const EDITOR_STYLES = `
    :host { display:block; }
    * { box-sizing:border-box; }
    .ed { color:var(--text); font:400 14px/1.35 var(--paper-font-common-base_-_font-family, Roboto, system-ui, sans-serif); }
    .f { position:relative; display:flex; align-items:center; gap:10px; min-height:56px; margin-top:14px; padding:6px 12px;
      border:1px solid var(--brd); border-radius:6px; background:var(--fld); transition:border-color .15s, box-shadow .15s; }
    .f:focus-within { border-color:var(--acc); box-shadow:inset 0 0 0 1px var(--acc); }
    .f > .lab { position:absolute; top:-8px; left:9px; padding:0 4px; background:var(--fld); color:var(--q);
      font-size:11px; line-height:14px; white-space:nowrap; pointer-events:none; }
    .f:focus-within > .lab { color:var(--accText); }
    .f .val { display:flex; flex:1; flex-direction:column; justify-content:center; min-width:0; }
    .f .val b { overflow:hidden; color:var(--text); font-size:15px; font-weight:400; white-space:nowrap; text-overflow:ellipsis; }
    .f .val small { overflow:hidden; margin-top:1px; color:var(--q); font-size:11px; white-space:nowrap; text-overflow:ellipsis; }
    .f .val.empty b { color:var(--ph); }
    .f .ei { flex:none; width:20px; height:20px; fill:var(--q); }
    .f .ei.ok { fill:var(--acc); }
    .f .ei.chev { width:18px; height:18px; }
    .f select { position:absolute; inset:0; width:100%; height:100%; margin:0; padding:0; border:0; opacity:0;
      cursor:pointer; -webkit-appearance:none; appearance:none; font-size:16px; }
    .f input { flex:1; width:100%; min-width:0; height:40px; margin:0; padding:0; border:0; border-radius:0; outline:none;
      background:transparent; color:var(--text); font-family:inherit; font-size:15px; font-weight:400; line-height:1.2; -webkit-appearance:none; appearance:none; }
    .f input::placeholder { color:var(--ph); opacity:1; }
    .sec { margin-top:20px; padding-top:16px; border-top:1px solid var(--line); }
    .sec:first-of-type { margin-top:6px; }
    .sec h4 { display:flex; align-items:center; gap:8px; margin:0; font-size:15px; font-weight:500; }
    .sec h4 .ei { width:20px; height:20px; fill:var(--acc); }
    .seg { display:inline-flex; margin-top:12px; overflow:hidden; border:1px solid var(--brd); border-radius:20px; }
    .seg button { display:flex; align-items:center; gap:6px; height:36px; margin:0; padding:0 16px; border:0; border-radius:0;
      background:transparent; color:var(--text); font:inherit; font-size:13px; cursor:pointer; }
    .seg button + button { border-left:1px solid var(--brd); }
    .seg button.on { background:var(--accSoft); color:var(--accText); }
    .seg button .ei { width:16px; height:16px; fill:currentColor; }
    .seg button:focus-visible, .ic:focus-visible, .add:focus-visible, .tog input:focus-visible { outline:2px solid var(--acc); outline-offset:2px; }
    .desc { margin-top:10px; color:var(--q); font-size:12px; line-height:1.45; }
    .desc .ei { width:14px; height:14px; fill:var(--q); vertical-align:-2px; margin-right:2px; }
    .pl { margin-top:12px; padding:2px 12px 14px; border:1px solid var(--line); border-radius:12px; background:var(--block); }
    .ph { display:flex; align-items:center; gap:8px; height:44px; }
    .num { display:flex; flex:none; align-items:center; justify-content:center; width:22px; height:22px; border-radius:50%;
      background:var(--accSoft); color:var(--accText); font-size:12px; font-weight:500; }
    .pn { min-width:0; overflow:hidden; font-weight:500; white-space:nowrap; text-overflow:ellipsis; }
    .main { flex:none; padding:1px 7px; border:1px solid var(--acc); border-radius:10px; color:var(--accText); font-size:10px; }
    .sp { flex:1; }
    .ic { display:flex; flex:none; align-items:center; justify-content:center; width:32px; height:32px; margin:0; padding:0;
      border:0; border-radius:50%; background:transparent; cursor:pointer; }
    .ic .ei { width:18px; height:18px; fill:var(--q); }
    .ic:hover { background:var(--hover); }
    .ic:hover .ei { fill:var(--text); }
    .ic.del:hover .ei { fill:#e57373; }
    .ic[disabled] { opacity:.28; pointer-events:none; }
    .add { display:flex; align-items:center; justify-content:center; gap:8px; width:100%; height:46px; margin:12px 0 0; padding:0;
      border:1px dashed var(--brd); border-radius:12px; background:transparent; color:var(--accText); font:inherit; font-size:14px; cursor:pointer; }
    .add .ei { width:18px; height:18px; fill:currentColor; }
    .add:hover { border-color:var(--acc); background:var(--accSoft); }
    .arow { display:flex; align-items:center; gap:10px; padding:10px 0 12px; border-bottom:1px solid var(--line); }
    .arow:last-child { border-bottom:0; }
    .arow .col { flex:1; min-width:0; }
    .arow .s { overflow:hidden; margin-bottom:2px; color:var(--q); font-size:11px; white-space:nowrap; text-overflow:ellipsis; }
    .arow .s b { color:var(--accText); font-weight:400; }
    .arow .f { min-height:48px; margin-top:10px; }
    .tog { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:46px; cursor:pointer; }
    .tog input { flex:none; position:relative; width:36px; height:20px; margin:0; border-radius:10px; background:var(--brd);
      cursor:pointer; -webkit-appearance:none; appearance:none; transition:background .15s; }
    .tog input::after { content:""; position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:#fff; transition:left .15s; }
    .tog input:checked { background:var(--accSoft); box-shadow:inset 0 0 0 1px var(--acc); }
    .tog input:checked::after { left:18px; background:var(--acc); }
    .bulb { position:relative; flex:none; display:inline-block; width:22px; height:22px; }
    .bulb i { position:absolute; inset:0; -webkit-mask:var(--m) center / contain no-repeat; mask:var(--m) center / contain no-repeat; }
    .bulb .glass { --m:${maskUrl(BULB_GLASS)}; }
    .bulb .base { --m:${maskUrl(BULB_BASE)}; background:var(--quiet); opacity:.8; }
    .b-live .glass { background:var(--live); }
    .b-live { filter:drop-shadow(0 0 3px var(--glow)); }
    .b-possible .glass { background:repeating-linear-gradient(135deg, var(--pos) 0 2px, var(--posS) 2px 4px); }
    .b-planned .glass { background:#141612; }
    .b-planned, .b-missing { filter:drop-shadow(0 0 .6px var(--bulbEdge)) drop-shadow(0 0 .6px var(--bulbEdge)); }
    .b-missing .glass { background:var(--off); }
    .bulb .mark { --m:${maskUrl(BULB_MARK)}; background:var(--em); }
    .b-emergency .glass { background:#141612; }
    .b-emergency { filter:drop-shadow(0 0 .7px var(--em)) drop-shadow(0 0 .7px var(--em)) drop-shadow(0 0 3px var(--emSoft)); }
    .rrow { padding:10px 0 12px; border-bottom:1px solid var(--line); }
    .rrow:last-of-type { border-bottom:0; }
    .rhead { display:flex; align-items:center; gap:10px; }
    .rhead .col { flex:1; min-width:0; }
    .rhead b { display:block; overflow:hidden; font-weight:500; white-space:nowrap; text-overflow:ellipsis; }
    .rhead small { display:block; color:var(--q); font-size:11px; }
    .rhead small.ok { color:var(--accText); }
    .rhead small.bad { color:#e57373; }
    .rbtns { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
    .rb { height:34px; margin:0; padding:0 14px; border:1px solid var(--brd); border-radius:17px; background:transparent;
      color:var(--accText); font:inherit; font-size:13px; cursor:pointer; }
    .rb:hover { border-color:var(--acc); background:var(--accSoft); }
    .rb.main { background:var(--accSoft); border-color:var(--acc); }
    .rb.warn { color:#e57373; }
    .rb[disabled] { opacity:.35; pointer-events:none; }
    .rb:focus-visible { outline:2px solid var(--acc); outline-offset:2px; }
    .rform { margin-top:10px; padding:2px 12px 14px; border:1px solid var(--acc); border-radius:12px; background:var(--block); }
    .rform .seg { flex-wrap:wrap; }
    .rform .seg button { padding:0 12px; }
    .roles { margin-top:12px; }
    .role { display:flex; align-items:baseline; gap:8px; padding:5px 0; font-size:12px; border-bottom:1px dashed var(--line); }
    .role:last-child { border-bottom:0; }
    .role .rl { flex:none; width:42%; color:var(--q); }
    .role .rv { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
    .role .rs { flex:none; font-size:11px; }
    .rs.ok { color:var(--accText); } .rs.bad { color:#e57373; } .rs.wait { color:var(--q); }
    .rmsg { margin-top:10px; padding:8px 10px; border-radius:8px; background:var(--accSoft); font-size:12px; line-height:1.45; }
    .rmsg.bad { background:rgba(229,115,115,.14); }
  `;

  class GrafikTehnikEditor extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._config = {};
      this._list = [];
      this._names = {};
      this._mode = "auto";
      this.shadowRoot.addEventListener("input", (event) => this._onInput(event));
      this.shadowRoot.addEventListener("change", (event) => this._onChange(event));
      this.shadowRoot.addEventListener("click", (event) => this._onClick(event));
    }

    setConfig(config) {
      // Our own change coming back from Home Assistant: keep focus, do not redraw.
      if (this._emitted && JSON.stringify(config) === this._emitted) {
        this._config = { ...config };
        return;
      }
      this._config = { ...config };
      this._mode = isManual(this._config) ? "manual" : "auto";
      this._list = this._mode === "manual" ? this._listFromConfig() : [];
      this._names = { ...(config.names && typeof config.names === "object" ? config.names : {}) };
      this._render();
    }

    set hass(hass) {
      const first = !this._hass;
      const dark = Boolean(hass?.themes?.darkMode);
      this._hass = hass;
      if (first || dark !== this._dark) {
        this._dark = dark;
        this._render();
        return;
      }
      // RDN profiles or services changed: refresh the «Зв'язок із РДН» section.
      const states = hass?.states ?? {};
      const signature = rdnEntityIds(hass).map((id) => `${id}:${states[id]?.state ?? ""}:${states[id]?.last_updated ?? ""}:` +
        `${states[id]?.attributes?.revision ?? ""}:${String(states[id]?.attributes?.protocol_versions ?? "")}`)
        .concat(Object.keys(hass?.services?.[RDN_DOMAIN] ?? {})).join("|");
      if (signature === this._rdnSig) return;
      this._rdnSig = signature;
      this._rdnCheck();
      const typing = this.shadowRoot.activeElement?.tagName === "INPUT";
      if (!typing) this._render();
    }

    _listFromConfig() {
      const config = this._config;
      const rest = Array.isArray(config.locations) ? config.locations : [];
      return [
        { name: config.location ?? "", today: config.today_entity ?? "", tomorrow: config.tomorrow_entity ?? "", link: config.rdn_source_id ?? "" },
        ...rest.filter((item) => item && typeof item === "object").map((item) => ({
          name: item.name ?? "", today: item.today_entity ?? "", tomorrow: item.tomorrow_entity ?? "", link: item.rdn_source_id ?? "",
        })),
      ];
    }

    _autoPlaces() {
      const config = { ...this._config, names: this._names };
      delete config.locations;
      delete config.auto_locations;
      return computePlaces(config, this._hass);
    }

    _source() {
      return sourceOf(this._config);
    }

    _sensorOptions(current) {
      const states = this._hass?.states ?? {};
      if (this._source() !== "alerts") {
        const list = this._source() === "dtek" ? dtekCalendars(this._hass)
          : this._source() === "yasno" ? yasnoSensors(this._hass) : svitloSensors(this._hass);
        if (current && !list.includes(current)) list.push(current);
        return list;
      }
      const { candidates } = scheduleSensors(this._hass);
      const extra = Object.keys(states).filter((id) => {
        if (!id.startsWith("sensor.") || candidates.includes(id)) return false;
        const attrs = states[id]?.attributes ?? {};
        return "planned_periods" in attrs || "possible_periods" in attrs;
      }).sort();
      const list = [...candidates, ...extra];
      if (current && !list.includes(current)) list.push(current);
      return list;
    }

    _sensorName(id) {
      return this._hass?.states?.[id]?.attributes?.friendly_name || id;
    }

    _blockTitle(item) {
      if (item.name?.trim()) return item.name.trim();
      if (item.link) return rdnProfile(this._hass, item.link)?.attributes?.label || rdnCacheAll()[item.link]?.label || "Профіль РДН";
      if (!item.today) return "Нове місто";
      const hass = this._hass;
      if (this._source() === "dtek") {
        const place = computePlaces({ source: "dtek", today_entity: item.today, auto_locations: false }, hass)[0];
        const region = dtekRegion(hass, item.today);
        const queue = place ? dtekQueue(hass, place) : "";
        if (region || queue) return [region, queue && `черга ${queue}`].filter(Boolean).join(" · ");
      }
      if (this._source() === "yasno") {
        const friendly = String(hass?.states?.[item.today]?.attributes?.friendly_name ?? "").replace(/\s*electricity\s*$/i, "");
        const device = hass?.devices?.[hass?.entities?.[item.today]?.device_id];
        const name = yasnoPlaceName(device?.name) || yasnoPlaceName(friendly);
        const queue = yasnoQueue(friendly);
        if (name || queue) return [name, queue && `черга ${queue}`].filter(Boolean).join(" · ");
      }
      if (this._source() === "svitlo") {
        const attrs = hass?.states?.[item.today]?.attributes ?? {};
        const region = regionLabel(attrs.region);
        const queue = placeQueue(hass?.states?.[item.today]);
        if (region || queue) return [region, queue && `черга ${queue}`].filter(Boolean).join(" · ");
      }
      const device = hass?.devices?.[hass?.entities?.[item.today]?.device_id];
      const fromDevice = cleanPlaceName(device?.name_by_user) || cleanPlaceName(device?.name);
      if (fromDevice) return fromDevice;
      const queue = placeQueue(hass?.states?.[item.today]);
      if (queue) return `Черга ${queue}`;
      const friendly = hass?.states?.[item.today]?.attributes?.friendly_name;
      return friendly ? friendly.replace(/\s*(графік|schedule).*$/iu, "") || friendly : "Нове місто";
    }

    _emit() {
      const config = { ...this._config };
      delete config.locations;
      delete config.names;
      delete config.auto_locations;
      const put = (key, value) => {
        if (value) config[key] = value;
        else delete config[key];
      };
      if (this._mode === "manual") {
        const [first = {}, ...rest] = this._list;
        delete config.rdn_sources;
        put("rdn_source_id", first.link);
        put("today_entity", first.link ? "" : first.today);
        put("tomorrow_entity", first.link || this._source() !== "alerts" ? "" : first.tomorrow);
        put("location", first.name?.trim());
        config.auto_locations = false;
        const locations = rest.map((item) => {
          const out = {};
          if (item.name?.trim()) out.name = item.name.trim();
          if (item.link) {
            out.rdn_source_id = item.link;
            return out;
          }
          if (item.today) out.today_entity = item.today;
          if (item.tomorrow && this._source() === "alerts") out.tomorrow_entity = item.tomorrow;
          return out;
        });
        if (locations.length) config.locations = locations;
      } else {
        delete config.rdn_source_id;
        if (Array.isArray(config.rdn_sources) && !config.rdn_sources.length) delete config.rdn_sources;
        const names = Object.fromEntries(Object.entries(this._names)
          .map(([id, name]) => [id, String(name ?? "").trim()])
          .filter(([id, name]) => name && id !== config.today_entity));
        if (Object.keys(names).length) config.names = names;
      }
      this._config = config;
      this._emitted = JSON.stringify(config);
      this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
    }

    _onInput(event) {
      const el = event.target;
      const kind = el.dataset?.kind;
      if (!kind || el.tagName !== "INPUT" || el.type === "checkbox") return;
      if (kind === "title") {
        this._config = { ...this._config };
        if (el.value.trim()) this._config.title = el.value;
        else delete this._config.title;
      } else if (kind === "primary") {
        this._config = { ...this._config, location: el.value };
        if (!el.value.trim()) delete this._config.location;
      } else if (kind === "alias") {
        this._names = { ...this._names, [el.dataset.id]: el.value };
      } else if (kind === "rdn-label") {
        if (this._rdn) this._rdn.label = el.value;
        return;
      } else if (kind === "list") {
        const item = this._list[Number(el.dataset.i)];
        if (!item) return;
        item.name = el.value;
        const head = el.closest(".pl")?.querySelector(".pn");
        if (head) head.textContent = this._blockTitle(item);
      }
      this._emit();
    }

    _onChange(event) {
      const el = event.target;
      if (el.tagName === "SELECT" && el.dataset.kind === "list") {
        const item = this._list[Number(el.dataset.i)];
        if (!item) return;
        item[el.dataset.key] = el.value;
        // A today sensor picked: offer its pair for tomorrow.
        if (el.dataset.key === "today" && el.value && !item.tomorrow && this._source() === "alerts") {
          const pair = discoverPlaces(this._hass).find((group) => group.today === el.value);
          if (pair?.tomorrow) item.tomorrow = pair.tomorrow;
        }
        this._emit();
        this._render();
      } else if (el.tagName === "SELECT" && el.dataset.kind?.startsWith("rdn-")) {
        this._rdnSelect(el.dataset.kind, el.dataset.role ?? "", el.value);
      } else if (el.tagName === "SELECT" && el.dataset.kind === "power") {
        this._config = { ...this._config };
        if (el.value) this._config.power_entity = el.value;
        else delete this._config.power_entity;
        this._emit();
        this._render();
      } else if (el.dataset?.kind === "toggle") {
        this._config = { ...this._config };
        if (el.checked) delete this._config[el.dataset.key];
        else this._config[el.dataset.key] = false;
        this._emit();
      }
    }

    _onClick(event) {
      const button = event.target.closest?.("button");
      if (!button) return;
      const { mode, act, source } = button.dataset;
      if (source && source !== this._source()) {
        const found = discoverPlaces(this._hass, source);
        const config = { ...this._config };
        for (const key of ["today_entity", "tomorrow_entity", "location", "locations", "names", "source"]) delete config[key];
        if (source !== "alerts") config.source = source;
        if (found[0]) {
          config.today_entity = found[0].today;
          if (source === "alerts" && found[0].tomorrow) config.tomorrow_entity = found[0].tomorrow;
        }
        this._config = config;
        this._names = {};
        const linked = (this._list ?? []).filter((item) => item.link);
        this._list = found.map((place) => ({ name: "", today: place.today, tomorrow: source === "alerts" ? place.tomorrow : "", link: "" }))
          .concat(linked);
        if (!this._list.length) this._list = [{ name: "", today: "", tomorrow: "", link: "" }];
        this._emit();
        this._render();
        return;
      }
      if (button.dataset.rdn) {
        this._rdnAction(button.dataset.rdn, button.dataset.key ?? "", button.dataset.v ?? "");
        return;
      }
      const i = Number(button.dataset.i);
      if (mode && mode !== this._mode) {
        if (mode === "manual") {
          this._list = this._autoPlaces().map((place, index) => place.link
            ? { name: "", today: "", tomorrow: "", link: place.link }
            : {
              name: index === 0 ? (this._config.location ?? "") : (String(this._names[place.today] ?? "").trim() || place.autoName),
              today: place.today, tomorrow: place.tomorrow, link: "",
            });
          if (!this._list.length) this._list = [{ name: "", today: "", tomorrow: "" }];
        } else {
          const [first = {}, ...rest] = this._list;
          this._config = { ...this._config };
          const links = this._list.filter((item) => item.link).map((item) => item.link);
          if (links.length) this._config.rdn_sources = links;
          if (first.today) this._config.today_entity = first.today;
          if (first.tomorrow) this._config.tomorrow_entity = first.tomorrow;
          if (first.name?.trim()) this._config.location = first.name.trim();
          this._names = { ...this._names };
          for (const item of rest) if (item.today && item.name?.trim()) this._names[item.today] = item.name.trim();
        }
        this._mode = mode;
        this._emit();
        this._render();
        return;
      }
      if (act === "add") this._list.push({ name: "", today: "", tomorrow: "", link: "" });
      else if (act === "del" && this._list.length > 1) this._list.splice(i, 1);
      else if (act === "up" && i > 0) [this._list[i - 1], this._list[i]] = [this._list[i], this._list[i - 1]];
      else if (act === "down" && i < this._list.length - 1) [this._list[i + 1], this._list[i]] = [this._list[i], this._list[i + 1]];
      else return;
      this._emit();
      this._render();
      if (act === "add") this.shadowRoot.querySelector(`.pl:last-of-type input[data-kind="list"]`)?.focus();
    }

    _textField(label, value, attrs, placeholder) {
      return `<label class="f"><span class="lab">${escapeHtml(label)}</span>` +
        `<input type="text" ${attrs} value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false"></label>`;
    }

    _sensorField(label, value, i, key) {
      const options = this._sensorOptions(value);
      return `<label class="f"><span class="lab">${escapeHtml(label)}</span>${edIcon("cal", value ? "ok" : "")}` +
        `<span class="val${value ? "" : " empty"}"><b>${escapeHtml(value ? this._sensorName(value) : options.length ? "Вибери сенсор" : "Сенсорів не знайдено")}</b>` +
        `${value && this._sensorName(value) !== value ? `<small>${escapeHtml(value)}</small>` : ""}</span>${edIcon("chevron", "chev")}` +
        `<select data-kind="list" data-i="${i}" data-key="${key}" aria-label="${escapeHtml(label)}">` +
        `<option value=""${value ? "" : " selected"}>— не вибрано —</option>` +
        options.map((id) => `<option value="${escapeHtml(id)}"${id === value ? " selected" : ""}>${escapeHtml(this._sensorName(id))}</option>`).join("") +
        `</select></label>`;
    }

    _powerField() {
      const value = this._config.power_entity ?? "";
      const states = this._hass?.states ?? {};
      const options = Object.keys(states).filter((id) => id.startsWith("binary_sensor.") ||
        (id.startsWith("sensor.") && (states[id]?.attributes?.unit_of_measurement === "V" || states[id]?.attributes?.device_class === "voltage")))
        .sort((a, b) => this._sensorName(a).localeCompare(this._sensorName(b), "uk"));
      if (value && !options.includes(value)) options.unshift(value);
      const label = "Датчик наявності світла";
      return `<label class="f"><span class="lab">${label}</span>${edIcon("cal", value ? "ok" : "")}` +
        `<span class="val${value ? "" : " empty"}"><b>${escapeHtml(value ? this._sensorName(value) : "Не вибрано")}</b>` +
        `${value && this._sensorName(value) !== value ? `<small>${escapeHtml(value)}</small>` : ""}</span>${edIcon("chevron", "chev")}` +
        `<select data-kind="power" aria-label="${label}">` +
        `<option value=""${value ? "" : " selected"}>— не вибрано —</option>` +
        options.map((id) => `<option value="${escapeHtml(id)}"${id === value ? " selected" : ""}>${escapeHtml(this._sensorName(id))}</option>`).join("") +
        `</select></label>`;
    }

    _autoMarkup() {
      const places = this._autoPlaces();
      const clock = kyivTime();
      if (!places.length) {
        return `<div class="desc">${edIcon("info")}Служб ${SOURCES[this._source()]} не знайдено. Перевір, що інтеграцію встановлено й налаштовано, або вибери сенсори в режимі «Вручну».</div>`;
      }
      const rows = places.map((place, index) => {
        if (place.link) {
          return `<div class="arow">${bulb(placeStateNow(this._hass, place, clock))}<div class="col">` +
            `<div class="s">${edIcon("link")}${escapeHtml(this._rdnLinkText(place.link))}</div><b>${escapeHtml(place.name || "Профіль РДН")}</b></div></div>`;
        }
        const short = place.today.replace(/^[a-z_]+\./, "");
        const value = index === 0 ? (this._config.location ?? "") : (this._names[place.today] ?? "");
        const field = index === 0
          ? this._textField("Назва міста", value, `data-kind="primary"`, place.autoName || place.device || "Назва міста")
          : this._textField("Назва міста", value, `data-kind="alias" data-id="${escapeHtml(place.today)}"`, place.autoName || place.device || "Назва міста");
        return `<div class="arow">${bulb(placeStateNow(this._hass, place, clock))}<div class="col">` +
          `<div class="s">${escapeHtml([place.device, short].filter(Boolean).join(" · "))}${index === 0 ? " · <b>основне</b>" : ""}</div>${field}</div></div>`;
      }).join("");
      const count = places.length;
      const word = count === 1 ? "службу" : count < 5 ? "служби" : "служб";
      return `<div class="desc">Картка сама знаходить усі служби ${SOURCES[this._source()]}. Нові з'являтимуться без налаштувань. Назву міста можна вписати тут, і перейменовувати пристрій не потрібно.</div>
        <div class="pl" style="padding-top:4px;padding-bottom:4px">${rows}</div>
        <div class="desc">${edIcon("info")}Знайдено ${count} ${word}. Якщо потрібне місто не знайшлося, перемкни на «Вручну».</div>`;
    }

    // ---- «Зв'язок із РДН»: the only place that writes a shared profile, and only
    // on an explicit «Зберегти джерело» / «Так, видалити» click.
    _rdnLinkText(id) {
      const profile = rdnProfile(this._hass, id);
      if (profile) return `З профілю РДН «${profile.attributes.label ?? ""}» · ревізія ${profile.attributes.revision ?? "?"}`;
      if (rdnRegistry(this._hass).loading) return "Профіль РДН завантажується…";
      return rdnCacheAll()[id] ? "Профіль РДН не знайдено: показуються останні відомі сенсори" : "Профіль РДН не знайдено";
    }

    _anchorLabel(source, id) {
      if (!id) return "";
      const hass = this._hass;
      const place = computePlaces({ source, today_entity: id, auto_locations: false }, hass)[0];
      if (!place) return this._sensorName(id);
      let queue = placeQueue(hass?.states?.[id]) || placeQueue(hass?.states?.[place.status]);
      if (source === "dtek") queue = dtekQueue(hass, place);
      if (source === "yasno") queue = yasnoQueue(String(hass?.states?.[id]?.attributes?.friendly_name ?? "").replace(/\s*electricity\s*$/i, ""));
      return [place.autoName || place.device || this._sensorName(id), queue && `черга ${queue}`].filter(Boolean).join(" · ");
    }

    _rdnAutoRoles(source, anchor) {
      if (!anchor) return {};
      const place = computePlaces({ source, today_entity: anchor, auto_locations: false }, this._hass)[0];
      return place ? rolesFromPlace(source, place) : {};
    }

    _rdnFormFromProfile(form, profile) {
      const attrs = profile.attributes;
      form.mode = "edit";
      form.expected = Number(attrs.revision) || 0;
      form.source = sourceOfAdapter(attrs.adapter) || form.source;
      form.anchor = attrs.anchor_entity ?? "";
      form.roles = { ...(attrs.entities ?? {}) };
      form.label = String(attrs.label ?? "");
    }

    _rdnOpen(key, mode) {
      const place = computePlaces(this._config, this._hass).find((item) => item.key === key);
      if (!place) return;
      clearTimeout(this._rdn?.timer);
      if (mode === "edit" && place.profile) {
        const form = { id: place.link, placeKey: key, manual: false, status: "idle", msg: "" };
        this._rdnFormFromProfile(form, rdnProfile(this._hass, place.link));
        const auto = this._rdnAutoRoles(form.source, form.anchor);
        form.manual = JSON.stringify(auto) !== JSON.stringify(form.roles);
        this._rdn = form;
      } else {
        const source = place.source || this._source();
        const anchor = place.today || discoverPlaces(this._hass, source)[0]?.today || "";
        this._rdn = { mode: "create", id: uuid4(), expected: 0, placeKey: key, source, anchor,
          roles: this._rdnAutoRoles(source, anchor), label: "", manual: false, status: "idle", msg: "" };
      }
    }

    _rdnSelect(kind, role, value) {
      const form = this._rdn;
      if (kind === "rdn-attach") {
        if (value) this._rdnLink("", value);
        this._render();
        return;
      }
      if (!form) return;
      if (kind === "rdn-anchor") {
        form.anchor = value;
        if (!form.manual) form.roles = this._rdnAutoRoles(form.source, value);
        else form.roles = { ...this._rdnAutoRoles(form.source, value), ...form.roles };
      } else if (kind === "rdn-role") {
        form.roles = { ...form.roles };
        if (value) form.roles[role] = value;
        else delete form.roles[role];
      }
      this._render();
    }

    _rdnProblems(form) {
      const hass = this._hass;
      const exists = (id) => Boolean(id && (hass?.states?.[id] || hass?.entities?.[id]));
      const problems = [];
      if (!form.anchor) problems.push("Вибери місце й чергу.");
      else if (!exists(form.anchor)) problems.push("Сутність місця не знайдено.");
      for (const role of RDN_REQUIRED[form.source] ?? []) {
        const id = role === "planned_calendar" && form.source === "dtek" || role === "electricity" ? form.anchor : form.roles[role];
        if (!id) problems.push(`Не вказано: ${ROLE_INFO[role][0]}.`);
        else if (!exists(id)) problems.push(`Не знайдено: ${ROLE_INFO[role][0]}.`);
      }
      const device = hass?.entities?.[form.anchor]?.device_id;
      if (device) {
        for (const [role, id] of Object.entries(form.roles)) {
          const other = hass?.entities?.[id]?.device_id;
          if (other && other !== device) problems.push(`«${ROLE_INFO[role]?.[0] ?? role}» належить іншому місцю.`);
        }
      }
      if (form.source === "alerts" && form.roles.today && form.roles.tomorrow) {
        const a = placeQueue(hass?.states?.[form.roles.today]);
        const b = placeQueue(hass?.states?.[form.roles.tomorrow]);
        if (a && b && a !== b) problems.push(`Черги не збігаються: сьогодні ${a}, завтра ${b}.`);
      }
      return problems;
    }

    _rdnEntities(form) {
      const entities = {};
      for (const role of Object.keys(RDN_ROLES[form.source] ?? {})) {
        const id = role === "electricity" || (form.source === "dtek" && role === "planned_calendar") ? form.anchor : form.roles[role];
        if (id) entities[role] = id;
      }
      return entities;
    }

    async _rdnCall(service, data) {
      const result = await this._hass.callWS({ type: "call_service", domain: RDN_DOMAIN, service, service_data: data, return_response: true });
      return result?.response ?? null;
    }

    _rdnErrorText(error) {
      const key = `${error?.translation_key ?? ""} ${error?.code ?? ""} ${error?.message ?? ""}`;
      if (/conflict/i.test(key)) return { kind: "conflict", text: "Профіль уже змінено з іншого пристрою або він уже існує. Натисни «Оновити з сервера», перевір поля й збережи ще раз." };
      if (/forbidden|unauthori[sz]ed|admin/i.test(key)) return { kind: "forbidden", text: "Змінювати спільне джерело може лише адміністратор Home Assistant." };
      if (/invalid/i.test(key)) return { kind: "invalid", text: `Сервер не прийняв дані${error?.message ? `: ${error.message}` : "."}` };
      if (/not_found|unknown_command|service_not_found/i.test(key)) return { kind: "unsupported", text: "Встановлена інтеграція РДН не підтримує цю дію. Онови її." };
      return { kind: "network", text: "" };
    }

    async _rdnSave() {
      const form = this._rdn;
      if (!form || form.status === "saving" || this._rdnProblems(form).length) return;
      const label = (form.label.trim() || this._anchorLabel(form.source, form.anchor) || "Джерело відключень").slice(0, 120);
      const data = { source_id: form.id, expected_revision: form.expected, schema_version: 1, label, adapter: ADAPTERS[form.source],
        timezone: "Europe/Kyiv", anchor_entity: form.anchor, entities: this._rdnEntities(form) };
      form.status = "saving";
      form.msg = "";
      form.draft = data;
      this._render();
      try {
        const response = await this._rdnCall("upsert_outage_source", data);
        const revision = Number(response?.revision);
        form.saved = Number.isFinite(revision) ? revision : form.expected + 1;
        form.status = "waiting";
        if (form.mode === "create") this._rdnLink(form.placeKey, form.id);
        form.placeKey = `rdn:${form.id}`;
        form.mode = "edit";
        form.expected = form.saved;
        clearTimeout(form.timer);
        form.timer = setTimeout(() => {
          if (this._rdn !== form || form.status !== "waiting") return;
          form.status = "pending";
          form.msg = `Сервер зберіг ревізію ${form.saved}, стан ще оновлюється.`;
          this._render();
        }, 10000);
        this._rdnCheck();
      } catch (error) {
        const { kind, text } = this._rdnErrorText(error);
        form.status = "error";
        form.conflict = kind === "conflict";
        if (kind === "network") {
          // No answer: never create a second profile; look at what the server has for this id.
          const profile = rdnProfile(this._hass, form.id);
          if (profile) {
            const created = form.mode === "create";
            this._rdnFormFromProfile(form, profile);
            if (created) this._rdnLink(form.placeKey, form.id);
            form.placeKey = `rdn:${form.id}`;
            form.msg = `Відповідь сервера не надійшла, але профіль існує (ревізія ${form.expected}). Поля показано з сервера; щоб змінити — збережи ще раз.`;
          } else {
            form.lostAnswer = true;
            form.msg = "Немає відповіді від сервера. Спробуй ще раз: буде використано той самий ідентифікатор, другий профіль не з'явиться.";
          }
        } else {
          form.msg = text;
        }
      }
      this._render();
    }

    // After a save: done when the profile state has a revision ≥ the returned one;
    // the fields are compared too, another device may have saved in between.
    _rdnCheck() {
      const form = this._rdn;
      if (form?.lostAnswer && form.status === "error") {
        // The answer was lost but the server did save: show what it has, never create again.
        const profile = rdnProfile(this._hass, form.id);
        if (!profile) return;
        const created = form.mode === "create";
        this._rdnFormFromProfile(form, profile);
        if (created) this._rdnLink(form.placeKey, form.id);
        form.placeKey = `rdn:${form.id}`;
        form.lostAnswer = false;
        form.status = "idle";
        form.msg = `Відповідь сервера не надійшла, але профіль збережено (ревізія ${form.expected}). Поля показано з сервера.`;
        return;
      }
      if (!form || !["waiting", "pending"].includes(form.status)) return;
      const profile = rdnProfile(this._hass, form.id);
      const revision = Number(profile?.attributes?.revision);
      if (!profile || !(revision >= form.saved)) return;
      clearTimeout(form.timer);
      const attrs = profile.attributes;
      const same = attrs.label === form.draft.label && attrs.adapter === form.draft.adapter && attrs.anchor_entity === form.draft.anchor_entity &&
        JSON.stringify(Object.entries(attrs.entities ?? {}).sort()) === JSON.stringify(Object.entries(form.draft.entities).sort());
      this._rdnFormFromProfile(form, profile);
      form.status = "done";
      form.msg = same ? `Збережено · ревізія ${revision}.`
        : `Профіль має ревізію ${revision}, але його вже змінили з іншого пристрою. Показано поточні поля з сервера.`;
    }

    _rdnLink(key, id) {
      const oldId = key.startsWith("rdn:") ? key.slice(4) : "";
      if (this._mode === "manual") {
        const index = key ? this._list.findIndex((item) => (item.link ? `rdn:${item.link}` : item.today) === key) : -1;
        if (index >= 0) this._list[index] = { name: this._list[index].name ?? "", today: "", tomorrow: "", link: id };
        else if (!this._list.some((item) => item.link === id)) this._list.push({ name: "", today: "", tomorrow: "", link: id });
      } else {
        const list = (Array.isArray(this._config.rdn_sources) ? this._config.rdn_sources : []).filter((item) => item !== oldId);
        if (!list.includes(id)) list.push(id);
        this._config = { ...this._config, rdn_sources: list };
      }
      this._emit();
    }

    _rdnUnlink(key) {
      const id = key.slice(4);
      const attrs = rdnProfile(this._hass, id)?.attributes ?? rdnCacheAll()[id] ?? null;
      const source = sourceOfAdapter(attrs?.adapter);
      if (this._mode === "manual") {
        const index = this._list.findIndex((item) => item.link === id);
        if (index < 0) return;
        if (attrs?.anchor_entity && source === this._source()) {
          this._list[index] = { name: this._list[index].name ?? "", today: attrs.anchor_entity,
            tomorrow: source === "alerts" ? attrs.entities?.tomorrow ?? "" : "", link: "" };
          this._rdnMsg = "Місце від'єднано й тепер має власні сенсори.";
        } else {
          this._list.splice(index, 1);
          this._rdnMsg = "Місце прибрано з картки: його інтеграція відрізняється від джерела картки.";
        }
        if (!this._list.length) this._list = [{ name: "", today: "", tomorrow: "", link: "" }];
      } else {
        const list = (Array.isArray(this._config.rdn_sources) ? this._config.rdn_sources : []).filter((item) => item !== id);
        this._config = { ...this._config, rdn_sources: list };
        this._rdnMsg = "Місце від'єднано. Профіль у РДН лишився.";
      }
      this._emit();
    }

    async _rdnDelete(key) {
      const id = key.slice(4);
      const profile = rdnProfile(this._hass, id);
      this._rdnConfirm = "";
      if (!profile) {
        this._rdnUnlink(key);
        this._render();
        return;
      }
      try {
        await this._rdnCall("delete_outage_source", { source_id: id, expected_revision: Number(profile.attributes.revision) || 0 });
        this._rdnUnlink(key);
        this._rdnMsg = "Спільний профіль видалено. Інтеграції відключень і їхні сенсори лишилися.";
      } catch (error) {
        const { kind, text } = this._rdnErrorText(error);
        this._rdnMsg = kind === "network" ? "Немає відповіді від сервера. Профіль не змінено, спробуй ще раз." : text;
        this._rdnMsgBad = true;
      }
      this._render();
    }

    _rdnAction(action, key, value) {
      const form = this._rdn;
      this._rdnMsg = "";
      this._rdnMsgBad = false;
      if (action === "create" || action === "relink") this._rdnOpen(key, "create");
      else if (action === "edit") this._rdnOpen(key, "edit");
      else if (action === "unlink") this._rdnUnlink(key);
      else if (action === "delete") this._rdnConfirm = key;
      else if (action === "nodelete") this._rdnConfirm = "";
      else if (action === "yesdelete") {
        this._rdnDelete(key);
        return;
      } else if (action === "close") {
        clearTimeout(form?.timer);
        this._rdn = null;
      } else if (action === "save") {
        this._rdnSave();
        return;
      } else if (action === "manual" && form) {
        form.manual = !form.manual;
        if (!form.manual) form.roles = this._rdnAutoRoles(form.source, form.anchor);
      } else if (action === "adapter" && form && value !== form.source) {
        form.source = value;
        form.anchor = discoverPlaces(this._hass, value)[0]?.today || "";
        form.roles = this._rdnAutoRoles(value, form.anchor);
        form.manual = false;
      } else if (action === "reload" && form) {
        const profile = rdnProfile(this._hass, form.id);
        if (profile) {
          const created = form.mode === "create";
          this._rdnFormFromProfile(form, profile);
          if (created) this._rdnLink(form.placeKey, form.id);
          form.placeKey = `rdn:${form.id}`;
          form.status = "idle";
          form.msg = `Поля оновлено з сервера (ревізія ${form.expected}).`;
        } else {
          form.msg = "Профіль на сервері не знайдено.";
        }
      }
      this._render();
    }

    _rdnFormMarkup(form, ok) {
      const hass = this._hass;
      const anchors = discoverPlaces(hass, form.source).map((group) => group.today);
      if (form.anchor && !anchors.includes(form.anchor)) anchors.unshift(form.anchor);
      const roleNames = Object.keys(RDN_ROLES[form.source] ?? {});
      const required = RDN_REQUIRED[form.source] ?? [];
      const roleRow = (role) => {
        const id = role === "electricity" || (form.source === "dtek" && role === "planned_calendar") ? form.anchor : form.roles[role];
        const st = id ? hass?.states?.[id] : null;
        const known = Boolean(id && (st || hass?.entities?.[id]));
        const status = !id ? (required.includes(role) ? ["bad", "не вказано"] : ["wait", "немає"])
          : !known ? ["bad", "не знайдено"] : !st || ["unavailable", "unknown"].includes(st.state) ? ["wait", "недоступна зараз"] : ["ok", "знайдено"];
        const fixed = role === "electricity" || (form.source === "dtek" && role === "planned_calendar");
        if (form.manual && !fixed) {
          const domain = ROLE_INFO[role][1];
          const device = hass?.entities?.[form.anchor]?.device_id;
          const options = Object.keys(hass?.states ?? {}).filter((entity) => entity.startsWith(`${domain}.`))
            .sort((a, b) => Number(hass?.entities?.[b]?.device_id === device) - Number(hass?.entities?.[a]?.device_id === device) || a.localeCompare(b));
          return `<label class="f"><span class="lab">${escapeHtml(ROLE_INFO[role][0])}${required.includes(role) ? " *" : ""}</span>` +
            `<span class="val${id ? "" : " empty"}"><b>${escapeHtml(id ? this._sensorName(id) : "Не вибрано")}</b>${id ? `<small>${escapeHtml(id)}</small>` : ""}</span>${edIcon("chevron", "chev")}` +
            `<select data-kind="rdn-role" data-role="${role}" aria-label="${escapeHtml(ROLE_INFO[role][0])}"><option value="">— не вибрано —</option>` +
            options.map((entity) => `<option value="${escapeHtml(entity)}"${entity === id ? " selected" : ""}>${escapeHtml(this._sensorName(entity))}</option>`).join("") +
            `</select></label>`;
        }
        return `<div class="role"><span class="rl">${escapeHtml(ROLE_INFO[role][0])}${required.includes(role) ? " *" : ""}</span>` +
          `<span class="rv">${escapeHtml(id || "—")}</span><span class="rs ${status[0]}">${status[1]}</span></div>`;
      };
      const problems = this._rdnProblems(form);
      const busy = form.status === "saving" || form.status === "waiting";
      return `<div class="rform">
        ${this._textField("Назва спільного джерела", form.label, 'data-kind="rdn-label" maxlength="120"', this._anchorLabel(form.source, form.anchor) || "Наприклад, Квартира · черга 4.1")}
        <div class="seg" role="group" aria-label="Інтеграція">
          ${Object.entries(SOURCE_BUTTONS).map(([key, label]) => `<button type="button" data-rdn="adapter" data-v="${key}" class="${form.source === key ? "on" : ""}" aria-pressed="${form.source === key}">${label}</button>`).join("")}
        </div>
        <label class="f"><span class="lab">Місце й черга</span>${edIcon("pin", form.anchor ? "ok" : "")}
          <span class="val${form.anchor ? "" : " empty"}"><b>${escapeHtml(form.anchor ? this._anchorLabel(form.source, form.anchor) : anchors.length ? "Вибери місце" : "Місць не знайдено")}</b>${form.anchor ? `<small>${escapeHtml(form.anchor)}</small>` : ""}</span>${edIcon("chevron", "chev")}
          <select data-kind="rdn-anchor" aria-label="Місце й черга"><option value=""${form.anchor ? "" : " selected"}>— не вибрано —</option>
            ${anchors.map((id) => `<option value="${escapeHtml(id)}"${id === form.anchor ? " selected" : ""}>${escapeHtml(this._anchorLabel(form.source, id))}</option>`).join("")}
          </select></label>
        <div class="roles">${roleNames.map(roleRow).join("")}</div>
        <div class="rbtns"><button type="button" class="rb" data-rdn="manual">${form.manual ? "Ролі — автоматично" : "Змінити окремі ролі"}</button></div>
        ${problems.length ? `<div class="rmsg bad">${problems.map(escapeHtml).join("<br>")}</div>` : ""}
        <div class="desc">${edIcon("info")}«Зберегти джерело» змінює його одразу для всіх пов'язаних карток і РДН на всіх пристроях. Кнопка «Скасувати» редактора цю зміну не відкотить. Незбережені поля нічого не змінюють.</div>
        <div class="rbtns">
          <button type="button" class="rb main" data-rdn="save"${!ok || problems.length || busy ? " disabled" : ""}>${form.status === "saving" ? "Зберігаю…" : form.status === "waiting" ? "Чекаю підтвердження…" : "Зберегти джерело"}</button>
          ${form.conflict ? '<button type="button" class="rb" data-rdn="reload">Оновити з сервера</button>' : ""}
          <button type="button" class="rb" data-rdn="close">Закрити</button>
        </div>
        ${form.msg ? `<div class="rmsg${form.status === "error" ? " bad" : ""}">${escapeHtml(form.msg)}</div>` : ""}
      </div>`;
    }

    _rdnMarkup() {
      const hass = this._hass;
      const registry = rdnRegistry(hass);
      const ok = registry.ok;
      const intro = ok
        ? "Необов'язково. Пов'язане місце бере сенсори зі спільного профілю, а картка РДН показує ці відключення на цінах. Зміни профілю діють одразу на всіх пристроях."
        : registry.installed
          ? "Встановлена версія «РДН · ТЕХНіКА» ще не підтримує спільні джерела відключень. Онови інтеграцію, щоб показувати відключення на графіку РДН. Картка працює як завжди."
          : "Необов'язково. Щоб показувати відключення на графіку цін РДН, встанови інтеграцію «РДН · ТЕХНіКА». Без неї картка працює як завжди.";
      const places = computePlaces(this._config, hass);
      const form = this._rdn;
      const rows = places.map((place) => {
        const title = place.link ? (place.name || "Профіль РДН") : this._anchorLabel(place.source, place.today) || place.name || place.today;
        const state = !place.link ? ["", "не пов'язано"]
          : place.profile && place.broken?.length
            ? ["bad", `пов'язано · ревізія ${place.revision ?? "?"} · не знайдено: ${place.broken.map((role) => ROLE_INFO[role]?.[0] ?? role).join(", ")}`]
          : place.profile ? ["ok", `пов'язано · ревізія ${place.revision ?? "?"}`]
          : place.loading ? ["", "профіль завантажується…"] : ["bad", "профіль не знайдено"];
        const key = escapeHtml(place.key);
        let buttons = "";
        if (!place.link) buttons = `<button type="button" class="rb" data-rdn="create" data-key="${key}"${ok ? "" : " disabled"}>Використовувати в РДН</button>`;
        else if (place.profile) {
          buttons = `<button type="button" class="rb" data-rdn="edit" data-key="${key}"${ok ? "" : " disabled"}>Змінити джерело</button>` +
            `<button type="button" class="rb" data-rdn="unlink" data-key="${key}">Від'єднати</button>` +
            `<button type="button" class="rb warn" data-rdn="delete" data-key="${key}"${ok ? "" : " disabled"}>Видалити спільний профіль</button>`;
        } else if (!place.loading) {
          buttons = `<button type="button" class="rb" data-rdn="unlink" data-key="${key}">Від'єднати</button>` +
            `<button type="button" class="rb" data-rdn="relink" data-key="${key}"${ok ? "" : " disabled"}>Пов'язати заново</button>`;
        }
        const confirm = this._rdnConfirm === place.key
          ? `<div class="rmsg bad">Видалити спільний профіль «${escapeHtml(title)}»? РДН та інші картки втратять це джерело.
            <div class="rbtns"><button type="button" class="rb warn" data-rdn="yesdelete" data-key="${key}">Так, видалити</button><button type="button" class="rb" data-rdn="nodelete">Ні</button></div></div>` : "";
        const open = form && form.placeKey === place.key ? this._rdnFormMarkup(form, ok) : "";
        return `<div class="rrow"><div class="rhead">${bulb(placeStateNow(hass, place, kyivTime()))}<div class="col"><b>${escapeHtml(title)}</b>` +
          `<small class="${state[0]}">${escapeHtml(state[1])}</small></div></div><div class="rbtns">${buttons}</div>${confirm}${open}</div>`;
      }).join("");
      const orphanForm = form && !places.some((place) => place.key === form.placeKey) ? this._rdnFormMarkup(form, ok) : "";
      const linked = new Set(places.map((place) => place.link).filter(Boolean));
      const free = ok ? rdnProfiles(hass).filter((st) => !linked.has(st.attributes.source_id)) : [];
      const attach = free.length ? `<label class="f"><span class="lab">Додати наявне спільне джерело</span>${edIcon("link")}<span class="val empty"><b>Вибери профіль</b></span>${edIcon("chevron", "chev")}
        <select data-kind="rdn-attach" aria-label="Додати наявне спільне джерело"><option value="" selected>— вибери —</option>
        ${free.map((st) => `<option value="${escapeHtml(st.attributes.source_id)}">${escapeHtml(st.attributes.label ?? st.attributes.source_id)}</option>`).join("")}</select></label>` : "";
      return `<div class="sec"><h4>${edIcon("link")}Зв'язок із РДН</h4>
        <div class="desc">${intro}</div>
        ${this._rdnMsg ? `<div class="rmsg${this._rdnMsgBad ? " bad" : ""}">${escapeHtml(this._rdnMsg)}</div>` : ""}
        <div class="pl" style="padding-top:4px;padding-bottom:4px">${rows}</div>${orphanForm}${attach}
      </div>`;
    }

    _manualMarkup() {
      const last = this._list.length - 1;
      const blocks = this._list.map((item, i) => `<div class="pl">
        <div class="ph"><span class="num">${i + 1}</span><span class="pn">${escapeHtml(this._blockTitle(item))}</span>${i === 0 ? '<span class="main">основне</span>' : ""}<span class="sp"></span>
          <button type="button" class="ic" data-act="up" data-i="${i}" aria-label="Вище"${i === 0 ? " disabled" : ""}>${edIcon("up")}</button>
          <button type="button" class="ic" data-act="down" data-i="${i}" aria-label="Нижче"${i === last ? " disabled" : ""}>${edIcon("down")}</button>
          <button type="button" class="ic del" data-act="del" data-i="${i}" aria-label="Видалити"${last === 0 ? " disabled" : ""}>${edIcon("trash")}</button></div>
        ${this._textField("Назва міста", item.name, `data-kind="list" data-i="${i}"`, item.link ? this._blockTitle({ link: item.link }) : "Наприклад, Миколаїв")}
        ${item.link ? `<div class="desc">${edIcon("link")}${escapeHtml(this._rdnLinkText(item.link))}</div>` : this._source() !== "alerts"
          ? this._sensorField(ANCHOR_LABEL[this._source()], item.today, i, "today")
          : `${this._sensorField("Сенсор графіка на сьогодні", item.today, i, "today")}
        ${this._sensorField("Сенсор графіка на завтра", item.tomorrow, i, "tomorrow")}`}
      </div>`).join("");
      return `<div class="desc">Вкажи сенсори для кожного міста. Перше місто відкривається за замовчуванням.</div>${blocks}
        <button type="button" class="add" data-act="add">${edIcon("plus")}Додати населений пункт</button>`;
    }

    _render() {
      if (!this._hass) return;
      const palette = EDITOR_PALETTE[this._dark ? "dark" : "light"];
      const vars = Object.entries(palette).map(([key, value]) => `--${key}:${value}`).join(";");
      const config = this._config;
      const toggle = (key, label) =>
        `<label class="tog"><span>${label}</span><input type="checkbox" data-kind="toggle" data-key="${key}"${config[key] === false ? "" : " checked"}></label>`;
      this.shadowRoot.innerHTML = `<style>${EDITOR_STYLES}</style>
        <div class="ed" style="${vars}">
          ${this._textField("Заголовок (коли місто одне)", config.title ?? "", 'data-kind="title"', DEFAULTS.title)}
          <div class="sec"><h4>${edIcon("cal")}Джерело графіків</h4>
            <div class="seg" role="group" aria-label="Інтеграція з графіками">
              ${Object.entries(SOURCE_BUTTONS).map(([key, label]) => `<button type="button" data-source="${key}" class="${this._source() === key ? "on" : ""}" aria-pressed="${this._source() === key}">${label}</button>`).join("")}
            </div>
            <div class="desc">Картка бере графіки лише з вибраної інтеграції, інша не враховується.</div>
          </div>
          <div class="sec"><h4>${edIcon("pin")}Населені пункти</h4>
            <div class="seg" role="group" aria-label="Як знаходити населені пункти">
              <button type="button" data-mode="auto" class="${this._mode === "auto" ? "on" : ""}" aria-pressed="${this._mode === "auto"}">${edIcon("auto")}Авто</button>
              <button type="button" data-mode="manual" class="${this._mode === "manual" ? "on" : ""}" aria-pressed="${this._mode === "manual"}">${edIcon("hand")}Вручну</button>
            </div>
            ${this._mode === "auto" ? this._autoMarkup() : this._manualMarkup()}
          </div>
          <div class="sec"><h4>Відображення</h4>
            ${toggle("show_tomorrow", "Шкала «Завтра»")}
            ${this._powerField()}
            <div class="desc">Необов'язково. Датчик, який знає, чи є світло зараз (наприклад, мережа з інвертора). Лампочка першого міста показуватиме факт, а при розбіжності з графіком біля «Сьогодні» з'явиться «фактично: …».</div>
          </div>
          ${this._rdnMarkup()}
        </div>`;
    }
  }


  if (!customElements.get(EDITOR_TAG)) customElements.define(EDITOR_TAG, GrafikTehnikEditor);
  if (!customElements.get(CARD_TAG)) customElements.define(CARD_TAG, GrafikTehnikCard);
  if (!customElements.get(LEGACY_TAG)) customElements.define(LEGACY_TAG, class extends GrafikTehnikCard {});
  window.customCards ??= [];
  if (!window.customCards.some(({ type }) => type === CARD_TAG)) {
    window.customCards.push({
      type: CARD_TAG,
      name: "Графік відключень · ТЕХНіКА",
      description: `Графік відключень на сьогодні й завтра для Alerts Energy Outages. ${VERSION}.`,
      preview: true,
    });
  }
})();
