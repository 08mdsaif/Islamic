import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, generateStructured } from './api.js';
import {
  flushAppState,
  getAppValue,
  notifyAdminSession,
  setAppValue
} from './persistence.js';
import { computeQiblaBearing, getCardinalDirection, getCompassHeading } from './qibla.js';

// ==================== 1. NOAA ASTRONOMICAL SOLAR & PRAYER ENGINE ====================
    function to12Hr(t24) {
      if (!t24) return '--:--';
      const [hStr, mStr] = t24.split(':');
      let h = parseInt(hStr, 10);
      const ampm = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      return `${String(h).padStart(2, '0')}:${mStr} ${ampm}`;
    }

    function calculateAstronomicalPrayers(lat, lng, tz, year, monthZeroBased, day, fajrAngle = 18, ishaAngle = 18, isHanafi = true) {
      const d2r = Math.PI / 180;
      const r2d = 180 / Math.PI;
      const sinD = (d) => Math.sin(d * d2r);
      const cosD = (d) => Math.cos(d * d2r);
      const tanD = (d) => Math.tan(d * d2r);
      const asinD = (x) => Math.asin(Math.max(-1, Math.min(1, x))) * r2d;
      const acosD = (x) => Math.acos(Math.max(-1, Math.min(1, x))) * r2d;
      const atan2D = (y, x) => Math.atan2(y, x) * r2d;

      const y = monthZeroBased + 1 <= 2 ? year - 1 : year;
      const m = monthZeroBased + 1 <= 2 ? monthZeroBased + 13 : monthZeroBased + 1;
      const A = Math.floor(y / 100);
      const B = 2 - A + Math.floor(A / 4);
      const jd = Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + B - 1524.5;
      const D = jd - 2451545.0;

      const g = (357.529 + 0.98560028 * D) % 360;
      const q = (280.459 + 0.98564736 * D) % 360;
      const L = (q + 1.915 * sinD(g) + 0.020 * sinD(2 * g)) % 360;
      const e = 23.439 - 0.00000036 * D;
      const RA = atan2D(cosD(e) * sinD(L), cosD(L)) / 15;
      const decl = asinD(sinD(e) * sinD(L));

      let eqt = (q / 15) - RA;
      if (eqt > 12) eqt -= 24;
      if (eqt < -12) eqt += 24;

      const solarNoon = 12 + tz - (lng / 15) - eqt;

      function hourAngleForElevation(alpha) {
        const num = sinD(alpha) - sinD(lat) * sinD(decl);
        const den = cosD(lat) * cosD(decl);
        const cosH = num / den;
        if (cosH < -1 || cosH > 1) return 0;
        return acosD(cosH) / 15;
      }

      const haSun = hourAngleForElevation(-0.833);
      const haFajr = hourAngleForElevation(-fajrAngle);
      const haIsha = hourAngleForElevation(-ishaAngle);

      const shadowFactor = isHanafi ? 2 : 1;
      const asrElevation = atan2D(1, shadowFactor + tanD(Math.abs(lat - decl)));
      const haAsr = hourAngleForElevation(asrElevation);

      const fajrHr = solarNoon - haFajr;
      const sehriHr = fajrHr - (10 / 60);
      const sunriseHr = solarNoon - haSun;
      const dhuhrHr = solarNoon + (2 / 60);
      const asrHr = solarNoon + haAsr;
      const sunsetHr = solarNoon + haSun;
      const maghribHr = sunsetHr + (1 / 60);
      const ishaHr = solarNoon + haIsha;

      function fmt24(hrFloat) {
        let totalMins = Math.round((((hrFloat % 24) + 24) % 24) * 60);
        if (totalMins >= 1440) totalMins -= 1440;
        const hh = String(Math.floor(totalMins / 60)).padStart(2, '0');
        const mm = String(totalMins % 60).padStart(2, '0');
        return `${hh}:${mm}`;
      }

      const raw24 = {
        sehri: fmt24(sehriHr), fajr: fmt24(fajrHr), sunrise: fmt24(sunriseHr),
        dhuhr: fmt24(dhuhrHr), asr: fmt24(asrHr), sunset: fmt24(sunsetHr),
        maghrib: fmt24(maghribHr), isha: fmt24(ishaHr)
      };

      return {
        raw24,
        sehri: to12Hr(raw24.sehri), fajr: to12Hr(raw24.fajr), sunrise: to12Hr(raw24.sunrise),
        dhuhr: to12Hr(raw24.dhuhr), asr: to12Hr(raw24.asr), sunset: to12Hr(raw24.sunset),
        maghrib: to12Hr(raw24.maghrib), isha: to12Hr(raw24.isha)
      };
    }

    // ==================== 2. SYNCHRONIZED HIJRI <-> GREGORIAN <-> HINDI ENGINE ====================
    const hijriAnchorEpoch = { hijriYear: 1448, hijriMonthIdx: 8, hijriDay: 1, gregYear: 2027, gregMonthIdx: 1, gregDay: 8 };
    const hijriMonthLengths = [30, 29, 30, 29, 30, 29, 30, 29, 30, 29, 30, 29];

    function hijriToGregorianDate(hYear, hMonthIdx, hDay, offset = 0) {
      let dayDiff = (hYear - hijriAnchorEpoch.hijriYear) * 354;
      if (hMonthIdx >= hijriAnchorEpoch.hijriMonthIdx) {
        for (let m = hijriAnchorEpoch.hijriMonthIdx; m < hMonthIdx; m++) dayDiff += hijriMonthLengths[m];
      } else {
        for (let m = hMonthIdx; m < hijriAnchorEpoch.hijriMonthIdx; m++) dayDiff -= hijriMonthLengths[m];
      }
      dayDiff += (hDay - hijriAnchorEpoch.hijriDay) + offset;
      return new Date(hijriAnchorEpoch.gregYear, hijriAnchorEpoch.gregMonthIdx, hijriAnchorEpoch.gregDay + dayDiff);
    }

    function gregorianToHijriDate(dateObj, offset = 0) {
      const anchorUtc = Date.UTC(hijriAnchorEpoch.gregYear, hijriAnchorEpoch.gregMonthIdx, hijriAnchorEpoch.gregDay + offset);
      const targetUtc = Date.UTC(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
      let diffDays = Math.round((targetUtc - anchorUtc) / 86400000);
      let y = hijriAnchorEpoch.hijriYear;
      let m = hijriAnchorEpoch.hijriMonthIdx;
      let d = hijriAnchorEpoch.hijriDay + diffDays;
      while (d > hijriMonthLengths[m]) {
        d -= hijriMonthLengths[m];
        m++;
        if (m >= 12) { m = 0; y++; }
      }
      while (d < 1) {
        m--;
        if (m < 0) { m = 11; y--; }
        d += hijriMonthLengths[m];
      }
      return { year: y, monthIdx: m, day: d };
    }

    // ==================== 4. URL, YOUTUBE & LOCAL FILE READER HELPERS ====================
    function normalizeUrl(raw) {
      const s = String(raw || '').trim();
      if (!s) return '';
      if (/^(https?:\/\/|data:|blob:)/i.test(s)) return s;
      if (/^(www\.|youtube\.com|youtu\.be|m\.youtube\.com|quran\.com|sunnah\.com|drive\.google\.com)/i.test(s) || /^[a-z0-9-]+(\.[a-z]{2,})+/i.test(s)) {
        return 'https://' + s;
      }
      return s;
    }

    function extractYouTubeId(input) {
      const s = String(input || '').trim();
      if (!s) return '';
      const patterns = [
        /(?:youtube\.com\/watch\?(?:.*&)?v=)([a-zA-Z0-9_-]{11})/,
        /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
        /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
        /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
        /(?:youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/
      ];
      for (const rx of patterns) {
        const m = s.match(rx);
        if (m && m[1]) return m[1];
      }
      if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
      return '';
    }

    function readUploadedFile(file) {
      return new Promise((resolve, reject) => {
        if (!file) return reject(new Error('No file selected'));
        const maxBytes = 3 * 1024 * 1024;
        if (file.size > maxBytes) {
          return reject(new Error('फ़ाइल 3 MB से छोटी चुनें ताकि MongoDB में सुरक्षित सहेजी जा सके।'));
        }
        const isText = file.type.startsWith('text/') || /\.(txt|md|csv|json)$/i.test(file.name);
        const mime = file.type || (isText
          ? 'text/plain'
          : /\.pdf$/i.test(file.name) ? 'application/pdf' : 'application/octet-stream');
        const reader = new FileReader();
        reader.onload = () => {
          resolve({
            name: file.name,
            mime,
            sizeKB: Math.max(1, Math.round(file.size / 1024)),
            dataUrl: reader.result,
            isText
          });
        };
        reader.onerror = () => reject(new Error('File read error'));
        if (isText) {
          reader.readAsText(file, 'UTF-8');
        } else {
          reader.readAsDataURL(file);
        }
      });
    }

    // ==================== 5. MASTER STATIC & DEFAULT DATA ====================
    const PRESET_CITIES = {
      delhi: { name: { hi: 'नई दिल्ली', ur: 'نئی دہلی', en: 'New Delhi' }, lat: 28.6139, lng: 77.2090, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      lucknow: { name: { hi: 'लखनऊ', ur: 'لکھنؤ', en: 'Lucknow' }, lat: 26.8467, lng: 80.9462, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      azamgarh: { name: { hi: 'आज़मगढ़', ur: 'اعظم گڑھ', en: 'Azamgarh' }, lat: 26.0739, lng: 83.1859, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      mumbai: { name: { hi: 'मुंबई', ur: 'ممبئی', en: 'Mumbai' }, lat: 19.0760, lng: 72.8777, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      hyderabad: { name: { hi: 'हैदराबाद', ur: 'حیدرآباد', en: 'Hyderabad' }, lat: 17.3850, lng: 78.4867, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      kolkata: { name: { hi: 'कोलकाता', ur: 'کولکاتا', en: 'Kolkata' }, lat: 22.5726, lng: 88.3639, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      bengaluru: { name: { hi: 'बेंगलुरु', ur: 'بنگلور', en: 'Bengaluru' }, lat: 12.9716, lng: 77.5946, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      patna: { name: { hi: 'पटना', ur: 'پٹنہ', en: 'Patna' }, lat: 25.5941, lng: 85.1376, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      srinagar: { name: { hi: 'श्रीनगर', ur: 'سری نگر', en: 'Srinagar' }, lat: 34.0837, lng: 74.7973, tz: 5.5, fajrAngle: 18, ishaAngle: 18 },
      mecca: { name: { hi: 'मक्का मुकर्रमा', ur: 'مکہ مکرمہ', en: 'Makkah' }, lat: 21.4225, lng: 39.8262, tz: 3.0, fajrAngle: 18.5, ishaAngle: 18.5 },
      medina: { name: { hi: 'मदीना मुनव्वरा', ur: 'مدینہ منورہ', en: 'Madinah' }, lat: 24.4672, lng: 39.6112, tz: 3.0, fajrAngle: 18.5, ishaAngle: 18.5 },
      dubai: { name: { hi: 'दुबई', ur: 'دبئی', en: 'Dubai' }, lat: 25.2048, lng: 55.2708, tz: 4.0, fajrAngle: 18.2, ishaAngle: 18 },
      london: { name: { hi: 'लंदन', ur: 'لندن', en: 'London' }, lat: 51.5074, lng: -0.1278, tz: 0.0, fajrAngle: 18, ishaAngle: 18 }
    };

    const MONTHS_GUIDE = [
      { no: 1, ar: 'مُحَرَّم', ur: 'محرم الحرام', hi: 'मुहर्रम', enName: 'Muharram', hindiCal: { hi: 'चैत्र', ur: 'چیت', en: 'Chaitra' }, en: { hi: 'जनवरी (January)', ur: 'جنوری (January)', en: 'January' } },
      { no: 2, ar: 'صَفَر', ur: 'صفر المظفر', hi: 'सफ़र', enName: 'Safar', hindiCal: { hi: 'वैशाख', ur: 'بیساکھ', en: 'Vaishakha' }, en: { hi: 'फ़रवरी (February)', ur: 'فروری (February)', en: 'February' } },
      { no: 3, ar: 'رَبِيع الأَوَّل', ur: 'ربیع الاول', hi: 'रबी-उल-अव्वल', enName: 'Rabi al-Awwal', hindiCal: { hi: 'ज्येष्ठ', ur: 'جیٹھ', en: 'Jyeshtha' }, en: { hi: 'मार्च (March)', ur: 'مارچ (March)', en: 'March' } },
      { no: 4, ar: 'رَبِيع الثَّانِي', ur: 'ربیع الثانی', hi: 'रबी-उस-सानी', enName: 'Rabi al-Thani', hindiCal: { hi: 'आषाढ़', ur: 'آشاڑھ', en: 'Ashadha' }, en: { hi: 'अप्रैल (April)', ur: 'اپریل (April)', en: 'April' } },
      { no: 5, ar: 'جُمَادَى الأُولَى', ur: 'جمادی الاولیٰ', hi: 'जुमादा-अल-ऊला', enName: 'Jumada al-Ula', hindiCal: { hi: 'श्रावण', ur: 'شراون', en: 'Shravana' }, en: { hi: 'मई (May)', ur: 'مئی (May)', en: 'May' } },
      { no: 6, ar: 'جُمَادَى الآخِرَة', ur: 'جمادی الاخریٰ', hi: 'जुमादा-अल-आख़िरा', enName: 'Jumada al-Akhirah', hindiCal: { hi: 'भाद्रपद', ur: 'بھادوں', en: 'Bhadrapada' }, en: { hi: 'जून (June)', ur: 'جون (June)', en: 'June' } },
      { no: 7, ar: 'رَجَب', ur: 'رجب المرجب', hi: 'रज्जब', enName: 'Rajab', hindiCal: { hi: 'आश्विन', ur: 'اشون', en: 'Ashwin' }, en: { hi: 'जुलाई (July)', ur: 'جولائی (July)', en: 'July' } },
      { no: 8, ar: 'شَعْبَان', ur: 'شعبان المعظم', hi: 'शाबान', enName: 'Shaban', hindiCal: { hi: 'कार्तिक', ur: 'کارتک', en: 'Kartika' }, en: { hi: 'अगस्त (August)', ur: 'اگست (August)', en: 'August' } },
      { no: 9, ar: 'رَمَضَان', ur: 'رمضان المبارک', hi: 'रमज़ान', enName: 'Ramadan', hindiCal: { hi: 'मार्गशीर्ष', ur: 'مارگ شیرش', en: 'Margashirsha' }, en: { hi: 'सितंबर (September)', ur: 'ستمبر (September)', en: 'September' } },
      { no: 10, ar: 'شَوَّال', ur: 'شوال المکرم', hi: 'शव्वाल', enName: 'Shawwal', hindiCal: { hi: 'पौष', ur: 'پوش', en: 'Pausha' }, en: { hi: 'अक्टूबर (October)', ur: 'اکتوبر (October)', en: 'October' } },
      { no: 11, ar: 'ذُو القَعْدَة', ur: 'ذوالقعدہ', hi: 'ज़िलक़ादा', enName: 'Dhul Qadah', hindiCal: { hi: 'माघ', ur: 'ماگھ', en: 'Magha' }, en: { hi: 'नवंबर (November)', ur: 'نومبر (November)', en: 'November' } },
      { no: 12, ar: 'ذُو الحِجَّة', ur: 'ذوالحجہ', hi: 'ज़िलहिज्जा', enName: 'Dhul Hijjah', hindiCal: { hi: 'फाल्गुन', ur: 'پھاگن', en: 'Phalguna' }, en: { hi: 'दिसंबर (December)', ur: 'دسمبر (December)', en: 'December' } }
    ];

    const I18N = {
      hi: {
        // subtitle: 'मोबाइल ऐप (PWA) • सटीक नमाज़ जंतरी, शजरा-ए-नसब, 3-भाषा कैलेंडर, Gemini AI आयत-हदीस व लाइव GPS',
        hints: {
          globalSearch: '🔍 जंतरी, कैलेंडर, रमज़ान, शजरा-ए-नसब, महत्वपूर्ण विषय या किताबें खोजें...',
          topicPrompt: 'कोई इस्लामी विषय लिखें (जैसे: ज़कात, सब्र, नमाज़)...',
          categoryHi: 'हिंदी श्रेणी', categoryUr: 'उर्दू श्रेणी', categoryEn: 'अंग्रेज़ी श्रेणी',
          titleHi: 'हिंदी शीर्षक', titleUr: 'उर्दू शीर्षक', titleEn: 'अंग्रेज़ी शीर्षक',
          detailHi: 'हिंदी में विस्तृत विवरण...', detailUr: 'उर्दू में विस्तृत विवरण...', detailEn: 'अंग्रेज़ी में विस्तृत विवरण...',
          takeawayHi: 'हिंदी में अमल की बात...', takeawayUr: 'उर्दू में अमल की बात...', takeawayEn: 'अंग्रेज़ी में अमल की बात...',
          ayatTopic: 'आयत का विषय लिखें (जैसे: सब्र, नमाज़)...',
          ayatRefHi: 'संदर्भ (हिंदी)', ayatRefUr: 'संदर्भ (उर्दू)', ayatRefEn: 'संदर्भ (अंग्रेज़ी)',
          hadithTopic: 'हदीस का विषय लिखें (जैसे: सच्चाई, पड़ोसी)...',
          hadithRefHi: 'हवाला (हिंदी)', hadithRefUr: 'हवाला (उर्दू)', hadithRefEn: 'हवाला (अंग्रेज़ी)',
          translationHi: 'हिंदी अनुवाद...', translationUr: 'उर्दू अनुवाद...', translationEn: 'अंग्रेज़ी अनुवाद...',
          excelSearch: '🔍 मासिक शीट में खोजें...', impSearch: '🔍 महत्वपूर्ण विषयों में खोजें...',
          libraryTitleHi: 'किताब का नाम (हिंदी)', libraryTitleUr: 'کتاب کا نام (اردو)', libraryTitleEn: 'किताब का नाम (अंग्रेज़ी)',
          author: 'लेखक / प्रकाशक का नाम',
          libraryDescHi: 'किताब का संक्षिप्त विवरण (हिंदी)...', libraryDescUr: 'کتاب کا مختصر تعارف (اردو)...', libraryDescEn: 'किताब का संक्षिप्त विवरण (अंग्रेज़ी)...',
          librarySearch: '🔍 लाइब्रेरी में किताब, लेखक, PDF या फ़ाइल खोजें...',
          articleTitle: 'लेख का शीर्षक...', articleBody: 'लेख लिखें...',
          noteName: 'आपका नाम', noteMessage: 'यहाँ अपना संदेश लिखें...',
          contactName: 'आपका नाम', contactPhone: 'WhatsApp / मोबाइल नंबर', contactMessage: 'अपना संदेश लिखें...'
        },
        selectCity: 'शहर / लाइव GPS:',
        sehri: 'सहरी अंत', fajr: 'फ़ज्र', sunrise: 'सूर्योदय', dhuhr: 'ज़ुहर', asr: 'अस्र', sunset: 'सूर्यास्त', maghrib: 'मग़रिब / इफ़्तार', isha: 'ईशा',
        navHome: 'होम ऐप', navJantri: 'नमाज़ जंतरी', navCalendar: 'कैलेंडर व त्योहार', navTree: 'शजरा-ए-नसब (ट्री)',
        navExcel: 'मंथली शीट', navImp: 'महत्वपूर्ण विषय', navLibrary: 'लाइब्रेरी', navWord: 'लेख, नोटपैड व गिनती', navQibla: 'क़िब्ला कंपास',
        navContact: 'संपर्क', navSecret: 'गुप्त मीटिंग व WhatsApp',
        adminLogin: 'एडमिन लॉगिन', adminActive: 'एडमिन सक्रिय (लॉक करें)',
        installApp: 'ऐप इंस्टॉल करें',
        todayTopicLabel: "आज का विषय (Today's Islamic Topic)",
        topicDetailHeading: 'विषय की विस्तृत इस्लामी व्याख्या:',
        dailyAyat: 'आज की आयत (क़ुरआन मजीद)', dailyHadith: 'आज की हदीस (हदीस-ए-नबवी ﷺ)',
        jantriHeading: 'नमाज़ जंतरी',
        calHeading: 'कैलेंडर',
        treeHeading: 'संपूर्ण शजरा-ए-नसब / पैग़म्बरी फैमिली ट्री',
        excelHeading: 'मंथली इस्लामिक कंटेंट शीट',
        impHeading: 'महत्वपूर्ण विषय (Important Topics)',
        libHeading: 'इस्लामिक लाइब्रेरी (किताबें, नूरानी क़ायदा, फोटो, PDF व लिंक)',
        qiblaTitle: 'खाना-ए-काबा (मक्का मुकर्रमा) दिशा',
        compassEnable: 'लाइव कंपास चालू करें',
        compassStop: 'कंपास रोकें',
        compassIdle: 'क़िब्ला की लाइव दिशा देखने के लिए कंपास चालू करें।',
        compassWaiting: 'दिशा सेंसर से जानकारी का इंतज़ार...',
        compassLive: 'लाइव कंपास चालू',
        compassInsecure: 'लाइव सेंसर के लिए HTTPS साइट खोलें।',
        compassDenied: 'कंपास की अनुमति नहीं मिली। ब्राउज़र सेटिंग में अनुमति दें।',
        compassUnsupported: 'इस डिवाइस पर लाइव कंपास उपलब्ध नहीं है। दिखाया कोण चुने हुए स्थान का है।',
        compassError: 'कंपास सेंसर शुरू नहीं हो सका।',
        compassBearing: 'क़िब्ला कोण',
        compassLocation: 'चुना हुआ स्थान',
        compassHeading: 'डिवाइस दिशा',
        compassCalibration: 'फ़ोन सपाट रखें; दिशा अस्थिर हो तो फ़ोन को 8 के आकार में घुमाकर कैलिब्रेट करें।',
        openHere: 'यहीं खोलें / पढ़ें', watchHere: 'वीडियो देखें', viewFile: 'फ़ाइल / फोटो देखें', uploadFile: 'फ़ाइल / फोटो अपलोड',
        edit: 'Edit', save: 'सेव करें', cancel: 'रद्द करें', close: 'बंद करें', deleteLbl: 'हटाएँ'
      },
      ur: {
        // subtitle: 'موبائل ایپ (PWA) • درست نماز جنتری، شجرہ نسب، سہ لسانی کیلنڈر، Gemini AI آیت و حدیث اور لائیو GPS',
        hints: {
          globalSearch: '🔍 نماز جنتری، کیلنڈر، رمضان، شجرہ نسب، اہم موضوعات یا کتابیں تلاش کریں...',
          topicPrompt: 'اسلامی موضوع لکھیں (مثلاً: زکوٰۃ، صبر، نماز)...',
          categoryHi: 'ہندی زمرہ', categoryUr: 'اردو زمرہ', categoryEn: 'انگریزی زمرہ',
          titleHi: 'ہندی عنوان', titleUr: 'اردو عنوان', titleEn: 'انگریزی عنوان',
          detailHi: 'ہندی میں تفصیلی وضاحت...', detailUr: 'اردو میں تفصیلی وضاحت...', detailEn: 'انگریزی میں تفصیلی وضاحت...',
          takeawayHi: 'ہندی میں قابلِ عمل بات...', takeawayUr: 'اردو میں قابلِ عمل بات...', takeawayEn: 'انگریزی میں قابلِ عمل بات...',
          ayatTopic: 'آیت کا موضوع لکھیں (مثلاً: صبر، نماز)...',
          ayatRefHi: 'حوالہ (ہندی)', ayatRefUr: 'حوالہ (اردو)', ayatRefEn: 'حوالہ (انگریزی)',
          hadithTopic: 'حدیث کا موضوع لکھیں (مثلاً: سچائی، پڑوسی)...',
          hadithRefHi: 'حوالہ (ہندی)', hadithRefUr: 'حوالہ (اردو)', hadithRefEn: 'حوالہ (انگریزی)',
          translationHi: 'ہندی ترجمہ...', translationUr: 'اردو ترجمہ...', translationEn: 'انگریزی ترجمہ...',
          excelSearch: '🔍 ماہانہ شیٹ میں تلاش کریں...', impSearch: '🔍 اہم موضوعات میں تلاش کریں...',
          libraryTitleHi: 'کتاب کا نام (ہندی)', libraryTitleUr: 'کتاب کا نام (اردو)', libraryTitleEn: 'کتاب کا نام (انگریزی)',
          author: 'مصنف / ناشر کا نام',
          libraryDescHi: 'کتاب کا مختصر تعارف (ہندی)...', libraryDescUr: 'کتاب کا مختصر تعارف (اردو)...', libraryDescEn: 'کتاب کا مختصر تعارف (انگریزی)...',
          librarySearch: '🔍 لائبریری میں کتاب، مصنف، PDF یا فائل تلاش کریں...',
          articleTitle: 'مضمون کا عنوان...', articleBody: 'مضمون لکھیں...',
          noteName: 'آپ کا نام', noteMessage: 'یہاں اپنا پیغام لکھیں...',
          contactName: 'آپ کا نام', contactPhone: 'WhatsApp / موبائل نمبر', contactMessage: 'اپنا پیغام لکھیں...'
        },
        selectCity: 'شہر / لائیو جی پی ایس:',
        sehri: 'اختتام سحری', fajr: 'فجر', sunrise: 'طلوع آفتاب', dhuhr: 'ظہر', asr: 'عصر', sunset: 'غروب آفتاب', maghrib: 'مغرب / افطار', isha: 'عشاء',
        navHome: 'ہوم ایپ', navJantri: 'نماز جنتری', navCalendar: 'کیلنڈر اور تہوار', navTree: 'شجرہ نسب (ٹری)',
        navExcel: 'ماہانہ شیٹ', navImp: 'اہم موضوعات', navLibrary: 'لائبریری', navWord: 'مضامین، نوٹ پیڈ اور گنتی', navQibla: 'قبلہ کمپاس',
        navContact: 'رابطہ', navSecret: 'خفیہ میٹنگ اور واٹس ایپ',
        adminLogin: 'ایڈمن لاگ ان', adminActive: 'ایڈمن فعال (لاک کریں)',
        installApp: 'ایپ انسٹال کریں',
        todayTopicLabel: "آج کا موضوع (Today's Islamic Topic)",
        topicDetailHeading: 'موضوع کی تفصیلی اسلامی وضاحت:',
        dailyAyat: 'آج کی آیت (قرآن مجید)', dailyHadith: 'آج کی حدیث (حدیث نبوی ﷺ)',
        jantriHeading: ' نماز جنتری',
        calHeading: 'کیلنڈر',
        treeHeading: 'مکمل شجرہ نسب / پیغمبری فیملی ٹری',
        excelHeading: 'ماہانہ اسلامی کنٹینٹ شیٹ',
        impHeading: 'اہم موضوعات (Important Topics)',
        libHeading: 'اسلامی لائبریری (کتابیں، نورانی قاعدہ، تصویر، PDF اور لنکس)',
        qiblaTitle: 'خانہ کعبہ (مکہ مکرمہ) کی سمت',
        compassEnable: 'لائیو کمپاس شروع کریں',
        compassStop: 'کمپاس روکیں',
        compassIdle: 'قبلہ کی لائیو سمت دیکھنے کے لیے کمپاس شروع کریں۔',
        compassWaiting: 'سمت کے سینسر سے معلومات کا انتظار...',
        compassLive: 'لائیو کمپاس فعال',
        compassInsecure: 'لائیو سینسر کے لیے HTTPS سائٹ کھولیں۔',
        compassDenied: 'کمپاس کی اجازت نہیں ملی۔ براؤزر کی ترتیبات میں اجازت دیں۔',
        compassUnsupported: 'اس ڈیوائس پر لائیو کمپاس دستیاب نہیں۔ دکھایا گیا زاویہ منتخب مقام کا ہے۔',
        compassError: 'کمپاس سینسر شروع نہیں ہو سکا۔',
        compassBearing: 'قبلہ کا زاویہ',
        compassLocation: 'منتخب مقام',
        compassHeading: 'ڈیوائس کی سمت',
        compassCalibration: 'فون ہموار رکھیں؛ سمت غیر مستحکم ہو تو فون کو آٹھ کی شکل میں گھما کر کیلیبریٹ کریں۔',
        openHere: 'یہیں کھولیں / پڑھیں', watchHere: 'ویڈیو دیکھیں', viewFile: 'فائل / تصویر دیکھیں', uploadFile: 'فائل / تصویر اپلوڈ',
        edit: 'ترمیم', save: 'محفوظ کریں', cancel: 'منسوخ کریں', close: 'بند کریں', deleteLbl: 'حذف کریں'
      },
      en: {
        // subtitle: 'Mobile App (PWA) • Accurate Namaz Jantri, Prophetic Family Tree, 3-Mode Calendar, Gemini AI & Live GPS',
        hints: {
          globalSearch: '🔍 Search prayer times, calendar, Ramadan, family tree, topics, or books...',
          topicPrompt: 'Enter an Islamic topic (e.g. Zakat, patience, prayer)...',
          categoryHi: 'Category (Hindi)', categoryUr: 'Category (Urdu)', categoryEn: 'Category (English)',
          titleHi: 'Title (Hindi)', titleUr: 'Title (Urdu)', titleEn: 'Title (English)',
          detailHi: 'Detailed explanation (Hindi)...', detailUr: 'Detailed explanation (Urdu)...', detailEn: 'Detailed explanation (English)...',
          takeawayHi: 'Practical takeaway (Hindi)...', takeawayUr: 'Practical takeaway (Urdu)...', takeawayEn: 'Practical takeaway (English)...',
          ayatTopic: 'Enter an ayat topic (e.g. patience, prayer)...',
          ayatRefHi: 'Reference (Hindi)', ayatRefUr: 'Reference (Urdu)', ayatRefEn: 'Reference (English)',
          hadithTopic: 'Enter a hadith topic (e.g. honesty, neighbors)...',
          hadithRefHi: 'Reference (Hindi)', hadithRefUr: 'Reference (Urdu)', hadithRefEn: 'Reference (English)',
          translationHi: 'Translation (Hindi)...', translationUr: 'Translation (Urdu)...', translationEn: 'Translation (English)...',
          excelSearch: '🔍 Search the monthly sheet...', impSearch: '🔍 Search important topics...',
          libraryTitleHi: 'Book title (Hindi)', libraryTitleUr: 'Book title (Urdu)', libraryTitleEn: 'Book title (English)',
          author: 'Author / publisher name',
          libraryDescHi: 'Short book summary (Hindi)...', libraryDescUr: 'Short book summary (Urdu)...', libraryDescEn: 'Short book summary (English)...',
          librarySearch: '🔍 Search books, authors, PDFs, or files...',
          articleTitle: 'Article title...', articleBody: 'Write your article...',
          noteName: 'Your name', noteMessage: 'Write your message here...',
          contactName: 'Your name', contactPhone: 'WhatsApp / mobile number', contactMessage: 'Write your message...'
        },
        selectCity: 'City / Live GPS:',
        sehri: 'Sehri End', fajr: 'Fajr', sunrise: 'Sunrise', dhuhr: 'Dhuhr', asr: 'Asr', sunset: 'Sunset', maghrib: 'Maghrib / Iftar', isha: 'Isha',
        navHome: 'Home App', navJantri: 'Namaz Jantri', navCalendar: 'Calendar & Festivals', navTree: 'Family Tree',
        navExcel: 'Monthly Sheet', navImp: 'Important Topics', navLibrary: 'Library', navWord: 'Articles, Notepad & Numbers', navQibla: 'Qibla Compass',
        navContact: 'Contact', navSecret: 'Secret Meeting & WhatsApp',
        adminLogin: 'Admin Login', adminActive: 'Admin Active (Lock)',
        installApp: 'Install App',
        todayTopicLabel: "Today's Islamic Topic",
        topicDetailHeading: 'Detailed Islamic Explanation:',
        dailyAyat: "Today's Verse (Al-Quran)", dailyHadith: "Today's Hadith (Sahih)",
        jantriHeading: 'Namaz Jantri',
        calHeading: 'Calendar',
        treeHeading: 'Complete Prophetic Family Tree (Shajra-e-Nasab)',
        excelHeading: 'Monthly Islamic Content Sheet',
        impHeading: 'Important Topics',
        libHeading: 'Islamic Library',
        qiblaTitle: 'Direction of Holy Kaaba (Makkah)',
        compassEnable: 'Enable live compass',
        compassStop: 'Stop compass',
        compassIdle: 'Enable the compass to see the live Qibla direction.',
        compassWaiting: 'Waiting for compass sensor...',
        compassLive: 'Live compass active',
        compassInsecure: 'Open the site over HTTPS to use the live sensor.',
        compassDenied: 'Compass permission was denied. Allow it in your browser settings.',
        compassUnsupported: 'Live compass is unavailable on this device. The bearing shown is for the selected location.',
        compassError: 'The compass sensor could not be started.',
        compassBearing: 'Qibla bearing',
        compassLocation: 'Selected location',
        compassHeading: 'Device heading',
        compassCalibration: 'Hold the phone flat. If the heading drifts, move it in a figure-eight to calibrate.',
        openHere: 'Open / Read Here', watchHere: 'Watch Video', viewFile: 'View File / Photo', uploadFile: 'Upload File / Photo',
        edit: 'Edit', save: 'Save', cancel: 'Cancel', close: 'Close', deleteLbl: 'Delete'
      }
    };

    const INITIAL_TOPICS = [
      {
        category: { hi: 'इबादत व नमाज़', ur: 'عبادت و نماز', en: 'Worship & Salah' },
        topic: { hi: 'नमाज़ की अहमियत और पाबंदी', ur: 'نماز کی اہمیت اور پابندی', en: 'Importance & Punctuality of Salah' },
        detail: {
          hi: 'नमाज़ इस्लाम का दूसरा सबसे बड़ा स्तंभ है और मोमिन की मेराज है। दिन-रात में पाँच बार अल्लाह के सामने खड़े होने से इंसान बुराइयों से बचता है और दिल को सच्चा सुकून मिलता है।',
          ur: 'نماز اسلام کا دوسرا سب سے بڑا ستون ہے اور مومن کی معراج ہے۔ دن رات میں پانچ مرتبہ اللہ کے حضور کھڑے ہونے سے انسان برائیوں سے بچتا ہے اور دل کو حقیقی سکون ملتا ہے۔',
          en: 'Salah is the second pillar of Islam and the spiritual ascension of a believer. Standing before Allah five times a day purifies the soul and brings tranquility to the heart.'
        },
        takeaway: {
          hi: 'अमल की बात: आज पाँचों वक्त की नमाज़ अज़ान के तुरंत बाद बा-जमाअत या अव्वल वक्त में अदा करने का पक्का इरादा करें।',
          ur: 'عمل کی بات: آج پانچوں وقت کی نماز اذان کے فوراً بعد باجماعت یا اول وقت میں ادا کرنے کا پختہ ارادہ کریں۔',
          en: 'Actionable Takeaway: Resolve to pray all five daily prayers promptly right after the Adhan.'
        }
      }
    ];

    const DEFAULT_DAILY_AYAT = {
      ref: { hi: 'सूरा अल-बक़रा 2:43', ur: 'سورۃ البقرہ 2:43', en: 'Surah Al-Baqarah 2:43' },
      arabic: 'وَأَقِيمُوا الصَّلَاةَ وَآتُوا الزَّكَاةَ وَارْكَعُوا مَعَ الرَّاكِعِينَ',
      trans: {
        hi: '"और नमाज़ क़ायम करो, ज़कात अदा करो और रुकू करने वालों के साथ मिलकर रुकू करो।"',
        ur: 'اور نماز قائم کرو، زکوٰۃ ادا کرو اور رکوع کرنے والوں کے ساتھ رکوع کرو۔',
        en: '"And establish prayer and give zakah and bow with those who bow [in worship and obedience]."'
      }
    };

    const DEFAULT_DAILY_HADITH = {
      ref: { hi: 'सहीह बुख़ारी (हदीस 645)', ur: 'صحیح بخاری (حدیث 645)', en: 'Sahih Al-Bukhari (645)' },
      arabic: 'صَلَاةُ الْجَمَاعَةِ تَفْضُلُ صَلَاةَ الْفَذِّ بِسَبْعٍ وَعِشْرِينَ دَرَجَةً',
      trans: {
        hi: '"जमाअत के साथ नमाज़ पढ़ना अकेले नमाज़ पढ़ने से सत्ताईस (27) दर्जे ज़्यादा फ़ज़ीलत रखता है।"',
        ur: 'جماعت کے ساتھ نماز پڑھنا اکیلے نماز پڑھنے سے ستائیس درجے زیادہ فضیلت رکھتا ہے۔',
        en: '"Prayer in congregation is twenty-seven times superior to prayer offered alone."'
      }
    };

    const INITIAL_FESTIVALS = [
      { id: 1, type: 'islamic', hijriMonth: 0, engMonth: 5, dateLabel: { hi: '1 मुहर्रम', ur: '1 محرم', en: '1st Muharram' }, title: { hi: 'इस्लामी नया साल (हिजरी नववर्ष)', ur: 'اسلامی نیا سال (ہجری نوسال)', en: 'Islamic New Year (Hijri New Year)' }, detail: { hi: 'मुहर्रम इस्लामी हिजरी कैलेंडर का पहला महीना है जो हज़रत मुहम्मद ﷺ की मक्का से मदीना की हिजरत की याद दिलाता है।', ur: 'محرم اسلامی ہجری کیلنڈر کا پہلا مہینہ ہے جو حضور ﷺ کی مکہ سے مدینہ ہجرت کی یاد دلاتا ہے۔', en: 'Muharram is the first month of the Islamic Hijri calendar marking the Hijrah of Prophet Muhammad ﷺ.' } },
      { id: 2, type: 'islamic', hijriMonth: 0, engMonth: 5, dateLabel: { hi: '10 मुहर्रम', ur: '10 محرم', en: '10th Muharram' }, title: { hi: 'यौम-ए-आशूरा और शहादत-ए-करबला', ur: 'یومِ عاشورہ اور شہادتِ کربلا', en: 'Day of Ashura & Martyrdom of Karbala' }, detail: { hi: '10 मुहर्रम को हज़रत मूसा (अ.) को फ़िरऔन से निजात मिली और करबला में हज़रत इमाम हुसैन (रज़ि.) ने हक़ की हिफ़ाज़त के लिए अज़ीम शहादत दी।', ur: '10 محرم کو حضرت موسیٰؑ کو فرعون سے نجات ملی اور کربلا میں حضرت امام حسینؓ نے حق کی حفاظت کے لیے عظیم شہادت پیش کی۔', en: 'On 10th Muharram Allah saved Prophet Musa (AS) from Pharaoh, and Imam Husain (RA) gave his sacrifice at Karbala.' } },
      { id: 3, type: 'islamic', hijriMonth: 2, engMonth: 7, dateLabel: { hi: '12 रबी-उल-अव्वल', ur: '12 ربیع الاول', en: '12th Rabi al-Awwal' }, title: { hi: 'यौम-ए-विलादत नबी-ए-करीम ﷺ (ईद मीलाद-उन-नबी)', ur: 'یومِ ولادت نبی کریم ﷺ (عید میلاد النبی)', en: 'Birth of Prophet Muhammad ﷺ (Mawlid)' }, detail: { hi: '12 रबी-उल-अव्वल को मक्का मुकर्रमा में आख़िरी पैग़म्बर हज़रत मुहम्मद सल्लल्लाहु अलैहि वसल्लम की विलादत हुई।', ur: '12 ربیع الاول کو مکہ مکرمہ میں آخری نبی حضرت محمد صلی اللہ علیہ وسلم کی ولادت باسعادت ہوئی۔', en: 'Prophet Muhammad ﷺ was born in Makkah on 12th Rabi al-Awwal.' } },
      { id: 4, type: 'islamic', hijriMonth: 6, engMonth: 11, dateLabel: { hi: '27 रज्जब', ur: '27 رجب', en: '27th Rajab' }, title: { hi: 'शब-ए-मेराज (वाक़िआ-ए-मेराज)', ur: 'شبِ معراج (واقعہ معراج)', en: 'Shab-e-Miraj (The Night Journey)' }, detail: { hi: '27 रज्जब की रात हुज़ूर ﷺ को मस्जिद-ए-हराम से मस्जिद-ए-अक़्सा और सातों आसमानों की सैर कराई गई और पाँच नमाज़ें फ़र्ज़ हुईं।', ur: '27 رجب کی رات حضور ﷺ کو مسجد حرام سے مسجد اقصیٰ اور ساتوں آسمانوں کی سیر کرائی گئی اور پانچ نمازیں فرض ہوئیں۔', en: 'On 27th Rajab Prophet Muhammad ﷺ experienced Al-Isra wal-Miraj and the five daily prayers were gifted.' } },
      { id: 5, type: 'islamic', hijriMonth: 8, engMonth: 1, dateLabel: { hi: '1 रमज़ान (8 फ़रवरी से शुरू)', ur: '1 رمضان (8 فروری سے آغاز)', en: '1st Ramadan (Starts Feb 8)' }, title: { hi: 'माह-ए-रमज़ानुल मुबारक का आग़ाज़ (पहला रोज़ा)', ur: 'ماہِ رمضان المبارک کا آغاز (پہلا روزہ)', en: 'Start of Holy Month of Ramadan (1st Fast)' }, detail: { hi: 'रमज़ान इस्लामी कैलेंडर का 9वाँ मुबारक महीना है जिसमें क़ुरआन मजीद नाज़िल हुआ और पूरे महीने फ़र्ज़ रोज़े रखे जाते हैं।', ur: 'رمضان اسلامی کیلنڈر کا نواں مبارک مہینہ ہے جس میں قرآن مجید نازل ہوا اور پورے مہینے فرض روزے رکھے جاتے ہیں۔', en: 'Ramadan is the 9th sacred month in which the Holy Quran was revealed, observed with daily fasting.' } },
      { id: 6, type: 'islamic', hijriMonth: 8, engMonth: 2, dateLabel: { hi: '27 रमज़ान', ur: '27 رمضان', en: '27th Ramadan' }, title: { hi: 'शब-ए-क़द्र (लैलतुल क़द्र)', ur: 'شبِ قدر (لیلۃ القدر)', en: 'Laylat al-Qadr (Night of Power)' }, detail: { hi: 'क़ुरआन मजीद के अनुसार शब-ए-क़द्र हज़ार महीनों की इबादत से बेहतर है।', ur: 'قرآن مجید کے مطابق شبِ قدر ہزار مہینوں کی عبادت سے بہتر ہے۔', en: 'Laylat al-Qadr is better than a thousand months of worship.' } },
      { id: 7, type: 'islamic', hijriMonth: 9, engMonth: 2, dateLabel: { hi: '1 शव्वाल', ur: '1 شوال', en: '1st Shawwal' }, title: { hi: 'ईद-उल-फ़ित्र (मीठी ईद)', ur: 'عید الفطر', en: 'Eid al-Fitr' }, detail: { hi: 'रमज़ान के रोज़ों की तकमील के शुक्राने में 1 शव्वाल को ईद-उल-फ़ित्र मनाई जाती है।', ur: 'رمضان کے روزوں کی تکمیل کے شکرانے میں 1 شوال کو عید الفطر منائی جاتی ہے۔', en: 'Celebrated on 1st Shawwal upon completing Ramadan fasts.' } },
      { id: 8, type: 'islamic', hijriMonth: 11, engMonth: 4, dateLabel: { hi: '10 ज़िलहिज्जा', ur: '10 ذوالحجہ', en: '10th Dhul Hijjah' }, title: { hi: 'ईद-उल-अज़हा', ur: 'عید الاضحیٰ', en: 'Eid al-Adha' }, detail: { hi: 'हज़रत इब्राहीम (अ.) व हज़रत इस्माईल (अ.) की सुन्नत में 10 ज़िलहिज्जा को ईद-उल-अज़हा मनाई जाती है।', ur: 'حضرت ابراہیمؑ و حضرت اسماعیلؑ کی سنت میں 10 ذوالحجہ کو عید الاضحیٰ منائی جاتی ہے۔', en: 'Commemorating the devotion of Prophet Ibrahim (AS) and Ismail (AS).' } },
      { id: 9, type: 'national', engMonth: 0, dateLabel: { hi: '26 जनवरी', ur: '26 جنوری', en: '26 January' }, title: { hi: 'गणतंत्र दिवस (Republic Day)', ur: 'یومِ جمہوریہ ہند (Republic Day)', en: 'Republic Day of India' }, detail: { hi: '26 जनवरी 1950 को भारत का संविधान लागू हुआ था। यह देश का प्रमुख राष्ट्रीय पर्व है।', ur: '26 جنوری 1950 کو ہندوستان کا آئین نافذ ہوا تھا۔ یہ ملک کا اہم قومی تہوار ہے۔', en: 'On 26 January 1950, the Constitution of India came into effect.' } },
      { id: 10, type: 'national', engMonth: 2, dateLabel: { hi: 'मार्च (फाल्गुन)', ur: 'مارچ (پھاگن)', en: 'March (Phalguna)' }, title: { hi: 'होली (रंगों का पर्व)', ur: 'ہولی (رنگوں کا تہوار)', en: 'Holi (Festival of Colors)' }, detail: { hi: 'वसंत ऋतु के आगमन और आपसी भाईचारे के रूप में मनाया जाने वाला प्रमुख भारतीय पर्व।', ur: 'موسمِ بہار کی آمد اور باہمی بھائی چارے کے طور پر منایا جانے والا تہوار۔', en: 'Spring festival celebrated across India.' } },
      { id: 11, type: 'national', engMonth: 7, dateLabel: { hi: '15 अगस्त', ur: '15 اگست', en: '15 August' }, title: { hi: 'स्वतंत्रता दिवस (Independence Day)', ur: 'یومِ آزادی ہند (Independence Day)', en: 'Independence Day of India' }, detail: { hi: '15 अगस्त 1947 को भारत को आज़ादी मिली। देश भर में तिरंगा फहराकर स्वतंत्रता दिवस मनाया जाता है।', ur: '15 اگست 1947 کو ہندوستان کو آزادی ملی۔ ملک بھر میں یومِ آزادی منایا جاتا ہے۔', en: 'India attained independence on 15 August 1947.' } },
      { id: 12, type: 'national', engMonth: 9, dateLabel: { hi: '2 अक्टूबर', ur: '2 اکتوبر', en: '2 October' }, title: { hi: 'गांधी जयंती व दशहरा', ur: 'گاندھی جینتی اور دسہرہ', en: 'Gandhi Jayanti & Dussehra' }, detail: { hi: 'राष्ट्रपिता महात्मा गांधी की जयंती तथा असत्य पर सत्य की विजय का पर्व।', ur: 'بابائے قوم مہاتما گاندھی کی جینتی اور برائی پر اچھائی کی فتح کا تہوار۔', en: 'Birth anniversary of Mahatma Gandhi and Dussehra festival.' } },
      { id: 13, type: 'national', engMonth: 10, dateLabel: { hi: 'नवंबर (कार्तिक)', ur: 'نومبر (کارتک)', en: 'November (Kartika)' }, title: { hi: 'दीपावली / दिवाली (Diwali)', ur: 'دیوالی (روشنیوں کا تہوار)', en: 'Diwali (Festival of Lights)' }, detail: { hi: 'अंधकार पर प्रकाश और ज्ञान की विजय के रूप में मनाया जाने वाला प्रमुख भारतीय पर्व।', ur: 'اندھیرے پر روشنی اور علم کی فتح کے طور پر منایا جانے والا تہوار۔', en: 'Festival of lights celebrated across India.' } },
      { id: 14, type: 'national', engMonth: 11, dateLabel: { hi: '25 दिसंबर', ur: '25 دسمبر', en: '25 December' }, title: { hi: 'क्रिसमस दिवस (Christmas Day)', ur: 'کرسمس ڈے', en: 'Christmas Day' }, detail: { hi: 'हज़रत ईसा (अलैहिस्सलाम) की विलादत की स्मृति में शांति और सद्भाव के रूप में मनाया जाने वाला दिन।', ur: 'حضرت عیسیٰ علیہ السلام کی ولادت کی یاد میں امن اور خیر سگالی کے طور پر منایا جانے والا دن۔', en: 'Commemorated globally in honor of Jesus (Prophet Isa AS).' } }
    ];

    const LINEAGE_PART1 = ['1. हज़रत आदम (अ.)', '2. हज़रत शीस (अ.)', '3. अनूश', '4. क़ैनान', '5. महलाईल', '6. यरद', '7. हज़रत इदरीस (अ.)', '8. मतूशलख़', '9. लमक', '10. हज़रत नूह (अ.)', '11. साम', '12. अर्फ़ख़शद', '13. शालख़', '14. आबिर / हूद (अ.)', '15. फ़ालिग़', '16. राऊ', '17. सारूग़', '18. नाहूर', '19. तारख़', '20. हज़रत इब्राहीम (अ.)'];
    const LINEAGE_PART2 = ['21. हज़रत इस्माईल (अ.)', '22. क़ैदार', '23. हमैल', '24. सलामान', '25. अवस', '26. बोज़', '27. क़मवाल', '28. उबय्य', '29. अव्वाम', '30. नाशिद', '31. हज़ा', '32. बलदास', '33. यदलाफ़', '34. ताबिख़', '35. जाहिम', '36. नाहिश', '37. माख़ी', '38. ऐफ़ी', '39. अबक़र', '40. उबैद', '41. अद्दआ', '42. हमदान', '43. सनबर', '44. यस्रबी', '45. यहज़न', '46. यलहन', '47. अरअवी', '48. ऐज़ी', '49. ज़ैशान', '50. ऐसर', '51. अफ़नाद', '52. ऐहाम', '53. मुक़स्सिर', '54. नाहिस', '55. ज़ारिह', '56. सुमय्य', '57. मुज़्ज़ी', '58. इवाज़', '59. अराम', '60. क़ैदार (द्वितीय)', '61. हमैसा', '62. नब्त', '63. सलैमान', '64. अल-यसअ', '65. उदद', '66. उद', '67. अदनान'];
    const LINEAGE_PART3 = ['68. मअद्द', '69. निज़ार', '70. मुज़र', '71. इल्यास', '72. मुद्रिका', '73. ख़ुज़ैमा', '74. किनाना', '75. अन-नज़्र', '76. मालिक', '77. फ़िह्र (क़ुरैश)', '78. ग़ालिब', '79. लुअय्य', '80. कअब', '81. मुर्रा', '82. किलाब', '83. क़ुसय्य', '84. अब्द मनाफ़', '85. हाशिम', '86. अब्दुल मुत्तलिब', '87. हज़रत अब्दुल्लाह व आमिना (रज़ि.)', '88. हज़रत मुहम्मद मुस्तफ़ा ﷺ'];

    const PROPHET_WIVES = [
      { name: '1. हज़रत ख़दीजा बिन्ते ख़ुवैलिद (रज़ि.)', bio: 'हुज़ूर ﷺ की पहली अहलिया और सबसे पहले ईमान लाने वाली उम्मुल मोमिनीन।' },
      { name: '2. हज़रत सौदा बिन्ते ज़मआ (रज़ि.)', bio: 'हज़रत ख़दीजा (रज़ि.) के विसाल के बाद निकाह में आने वाली सख़ी उम्मुल मोमिनीन।' },
      { name: '3. हज़रत आइशा सिद्दीक़ा बिन्ते अबू बक्र (रज़ि.)', bio: 'हज़रत अबू बक्र सिद्दीक़ (रज़ि.) की साहबज़ादी और अहादीस व फ़िक़्ह की महान आलिमा।' },
      { name: '4. हज़रत हफ़्सा बिन्ते उमर (रज़ि.)', bio: 'हज़रत उमर फ़ारूक़ (रज़ि.) की साहबज़ादी, जिनके पास क़ुरआन मजीद का असल नुस्ख़ा महफ़ूज़ रहा।' },
      { name: '5. हज़रत ज़ैनब बिन्ते ख़ुज़ैमा (रज़ि.)', bio: 'ग़रीबों की मदद करने के कारण "उम्मुल मसाकीन" के लक़ब से मशहूर।' },
      { name: '6. हज़रत उम्मे सलमा (हिंद रज़ि.)', bio: 'बड़ी दानिशमंद और हिकमत वाली उम्मुल मोमिनीन।' },
      { name: '7. हज़रत ज़ैनब बिन्ते जहश (रज़ि.)', bio: 'हुज़ूर ﷺ की फूफीज़ाद बहन और अत्यंत इबादतगुज़ार उम्मुल मोमिनीन।' },
      { name: '8. हज़रत जुवैरिया बिन्ते हारिस (रज़ि.)', bio: 'जिनके निकाह की बरकत से बनू मुस्तलिक़ के सैकड़ों क़ैदी आज़ाद हुए।' },
      { name: '9. हज़रत उम्मे हबीबा (रमला रज़ि.)', bio: 'हबशा की हिजरत करने वाली और इस्लाम पर मज़बूती से क़ायम रहने वाली उम्मुल मोमिनीन।' },
      { name: '10. हज़रत सफ़िय्या बिन्ते हुयय्य (रज़ि.)', bio: 'हज़रत हारून (अलैहिस्सलाम) की नस्ल से ताल्लुक रखने वाली उम्मुल मोमिनीन।' },
      { name: '11. हज़रत मैमूना बिन्ते हारिस (रज़ि.)', bio: 'हुज़ूर ﷺ की आख़िरी अहलिया-ए-मुहतरमा (उम्मुल मोमिनीन)।' }
    ];

    const PROPHET_CHILDREN = [
      { name: '1. हज़रत क़ासिम (रज़ि.) — शहज़ादे', bio: 'हुज़ूर ﷺ के सबसे बड़े शहज़ादे (माता: हज़रत ख़दीजा रज़ि.), इन्हीं के नाम पर कुन्नियत "अबुल क़ासिम" थी।' },
      { name: '2. हज़रत ज़ैनब (रज़ि.) — शहज़ादी', bio: 'हुज़ूर ﷺ की सबसे बड़ी साहबज़ादी (निकाह: हज़रत अबुल आस रज़ि.)।' },
      { name: '3. हज़रत रुक़य्या (रज़ि.) — शहज़ादी', bio: 'हुज़ूर ﷺ की साहबज़ादी (निकाह: हज़रत उस्मान ग़नी रज़ि.)।' },
      { name: '4. हज़रत उम्मे कुलसूम (रज़ि.) — शहज़ादी', bio: 'हज़रत रुक़य्या (रज़ि.) के विसाल के बाद हज़रत उस्मान ग़नी (रज़ि.) के निकाह में आईं।' },
      { name: '5. हज़रत फ़ातिमा ज़हरा (रज़ि.) — शहज़ादी', bio: 'ख़ातून-ए-जन्नत (निकाह: हज़रत अली रज़ि.) — इन्हीं से हुज़ूर ﷺ की नस्ल आगे चली।' },
      { name: '6. हज़रत अब्दुल्लाह (रज़ि.) — शहज़ादे', bio: 'हज़रत ख़दीजा (रज़ि.) से पैदा होने वाले शहज़ादे (लक़ब: तय्यिब व ताहिर)।' },
      { name: '7. हज़रत इब्राहीम (रज़ि.) — शहज़ादे', bio: 'मदीना मुनव्वरा में हज़रत मारिया क़िब्तिया (रज़ि.) से पैदा होने वाले शहज़ादे।' },
      { name: 'नवासे-नवासियाँ (अहल-ए-बैत)', bio: 'हज़रत इमाम हसन (रज़ि.), हज़रत इमाम हुसैन (रज़ि.), हज़रत मोहसिन (रज़ि.), हज़रत ज़ैनब बिन्ते अली (रज़ि.) और हज़रत उम्मे कुलसूम बिन्ते अली (रज़ि.)।' }
    ];

    function createDefaultFamilyTree() {
      const stageTitles = [
        'चरण 1: हज़रत आदम (अ.) से हज़रत इब्राहीम (अ.) तक (20 पीढ़ियाँ)',
        'चरण 2: हज़रत इस्माईल (अ.) से हज़रत अदनान तक (47 पीढ़ियाँ)',
        'चरण 3: अदनान से हुज़ूर सल्लल्लाहु अलैहि वसल्लम तक (सर्वसम्मत 21 पीढ़ियाँ)'
      ];
      const stageBadges = [
        'bg-emeraldDeep text-amber-300',
        'bg-amber-700 text-white',
        'bg-emeraldDeep text-amber-300'
      ];
      const prophetBio = 'वालिद-ए-मुहतरम: हज़रत अब्दुल्लाह (रज़ि.) • वालिदा-ए-माजिदा: हज़रत आमिना बिन्ते वहब (रज़ि.) — ख़ातमुन नबिय्यीन ﷺ।';
      const lineage = [LINEAGE_PART1, LINEAGE_PART2, LINEAGE_PART3];

      return {
        lineageStages: lineage.map((names, stageIndex) => ({
          title: stageTitles[stageIndex],
          badge: stageBadges[stageIndex],
          nodes: names.map((name, nodeIndex) => ({
            name,
            bio: stageIndex === 2 && nodeIndex === names.length - 1
              ? prophetBio
              : `${name} — ${stageTitles[stageIndex]}`
          }))
        })),
        wives: PROPHET_WIVES.map(wife => ({ ...wife })),
        children: PROPHET_CHILDREN.map(child => ({ ...child }))
      };
    }

    function mergeFamilyTree(savedTree) {
      const defaults = createDefaultFamilyTree();
      if (!savedTree || typeof savedTree !== 'object') return defaults;

      const mergeNodes = (defaultNodes, savedNodes) => defaultNodes.map((node, index) => {
        const savedNode = Array.isArray(savedNodes) ? savedNodes[index] : null;
        return {
          name: typeof savedNode?.name === 'string' ? savedNode.name : node.name,
          bio: typeof savedNode?.bio === 'string' ? savedNode.bio : node.bio
        };
      });

      return {
        lineageStages: defaults.lineageStages.map((stage, index) => ({
          ...stage,
          nodes: mergeNodes(stage.nodes, savedTree.lineageStages?.[index]?.nodes)
        })),
        wives: mergeNodes(defaults.wives, savedTree.wives),
        children: mergeNodes(defaults.children, savedTree.children)
      };
    }

    function loadFamilyTree() {
      try {
        return mergeFamilyTree(JSON.parse(getAppValue('ip_family_tree') || 'null'));
      } catch (error) {
        console.error('Could not read the saved family tree:', error);
        return createDefaultFamilyTree();
      }
    }

    const COUNTING_GUIDE = [
      { ar: '١ - وَاحِد', ur: '۱ - ایک', hi: 'वाहिद (1 - एक)' },
      { ar: '٢ - اِثْنَان', ur: '۲ - دو', hi: 'इस्नान (2 - दो)' },
      { ar: '٣ - ثَلَاثَة', ur: '۳ - تین', hi: 'सलासा (3 - तीन)' },
      { ar: '٤ - أَرْبَعَة', ur: '۴ - چار', hi: 'अरबआ (4 - चार)' },
      { ar: '٥ - خَمْسَة', ur: '۵ - پانچ', hi: 'ख़म्सा (5 - पाँच)' },
      { ar: '٦ - سِتَّة', ur: '۶ - چھ', hi: 'सित्ता (6 - छह)' },
      { ar: '٧ - سَبْعَة', ur: '۷ - سات', hi: 'सबआ (7 - सात)' },
      { ar: '٨ - ثَمَانِيَة', ur: '۸ - آٹھ', hi: 'समानिया (8 - आठ)' },
      { ar: '٩ - تِسْعَة', ur: '۹ - نو', hi: 'तिसआ (9 - नौ)' },
      { ar: '١٠ - عَشَرَة', ur: '۱۰ - دس', hi: 'अशरा (10 - दस)' },
      { ar: '٢٠ - عِشْرُون', ur: '۲۰ - بیس', hi: 'इशरून (20 - बीस)' },
      { ar: '٥٠ - خَمْسُون', ur: '۵۰ - پچاس', hi: 'ख़मसून (50 - पचास)' },
      { ar: '١٠٠ - مِائَة', ur: '۱۰۰ - سو', hi: 'मिआह (100 - सौ)' }
    ];

    const DEFAULT_LIBRARY_ITEMS = [
      {
        id: 1,
        title: { hi: 'नूरानी क़ायदा (ताजवीद के साथ)', ur: 'نورانی قاعدہ (تجوید کے ساتھ)', en: 'Noorani Qaida (With Tajweed)' },
        author: 'Islamic Education Board',
        category: { hi: 'तजवीद व क़ायदा', ur: 'تجوید و قاعدہ', en: 'Tajweed & Qaida' },
        linkUrl: '',
        youtubeUrl: '',
        uploadedFile: null,
        desc: { hi: 'अरबी हुरूफ़-ए-तहज्जी, मख़ारिज और हरकात सीखने का आसान पाठ।', ur: 'عربی حروفِ تہجی، مخارج اور حرکات سیکھنے کا آسان سبق۔', en: 'Step-by-step lessons on Arabic alphabet and Tajweed rules.' }
      },
      {
        id: 2,
        title: { hi: 'तफ़सीर इब्ने कसीर', ur: 'تفسیر ابن کثیر', en: 'Tafsir Ibn Kathir' },
        author: 'Hafiz Ibn Kathir',
        category: { hi: 'तफ़सीर-ए-क़ुरआन', ur: 'تفسیرِ قرآن', en: 'Quran Tafsir' },
        linkUrl: 'https://quran.com',
        youtubeUrl: '',
        uploadedFile: null,
        desc: { hi: 'क़ुरआन मजीद की सूरतों का प्रामाणिक अर्थ और शान-ए-नुज़ूल।', ur: 'قرآن مجید کی سورتوں کا مستند مفہوم اور شانِ نزول۔', en: 'Authentic commentary for the Surahs of the Holy Quran.' }
      },
      {
        id: 3,
        title: { hi: 'रियाज़-उस-सालिहीन', ur: 'ریاض الصالحین', en: 'Riyad-us-Saliheen' },
        author: 'Imam An-Nawawi',
        category: { hi: 'हदीस शरीफ़', ur: 'حدیث شریف', en: 'Sahih Hadith' },
        linkUrl: 'https://sunnah.com/riyadussalihin',
        youtubeUrl: '',
        uploadedFile: null,
        desc: { hi: 'सच्चाई, सब्र और अख़लाक़ की सहीह हदीसें।', ur: 'سچائی، صبر اور اخلاق کی صحیح احادیث۔', en: 'Authentic Hadiths on truthfulness, patience, and noble character.' }
      }
    ];

    function escapeRichTextHtml(text) {
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function markdownToRichHtml(markdown) {
      const formatInline = (text) => escapeRichTextHtml(text)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/__([^_]+)__/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/_([^_]+)_/g, '<em>$1</em>')
        .replace(/~~(.+?)~~/g, '<s>$1</s>');
      const blocks = [];
      let paragraphLines = [];
      let listType = '';
      let listItems = [];

      const flushParagraph = () => {
        if (paragraphLines.length) blocks.push(`<p>${paragraphLines.map(formatInline).join('<br>')}</p>`);
        paragraphLines = [];
      };
      const flushList = () => {
        if (listItems.length) blocks.push(`<${listType}>${listItems.map(item => `<li>${formatInline(item)}</li>`).join('')}</${listType}>`);
        listItems = [];
        listType = '';
      };

      for (const line of String(markdown || '').replace(/\r\n?/g, '\n').split('\n')) {
        const bullet = line.match(/^\s*[-*+•]\s+(.+)$/);
        const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
        const nextListType = bullet ? 'ul' : numbered ? 'ol' : '';
        if (nextListType) {
          flushParagraph();
          if (listType && listType !== nextListType) flushList();
          listType = nextListType;
          listItems.push((bullet || numbered)[1]);
        } else {
          flushList();
          if (line.trim()) paragraphLines.push(line);
          else flushParagraph();
        }
      }
      flushParagraph();
      flushList();
      return blocks.join('');
    }

    function normalizeRichTextHtml(value) {
      const html = String(value || '');
      const allowedTags = new Set([
        'strong', 'b', 'em', 'i', 'u', 's', 'del', 'p', 'div', 'br',
        'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3'
      ]);
      if (!/<(?:strong|b|em|i|u|s|del|p|div|br|ul|ol|li|blockquote|h[1-3])\b/i.test(html)) {
        return markdownToRichHtml(html);
      }

      const body = new DOMParser().parseFromString(html, 'text/html').body;
      const serialize = (node) => {
        if (node.nodeType === Node.TEXT_NODE) return escapeRichTextHtml(node.textContent || '');
        if (node.nodeType !== Node.ELEMENT_NODE) return '';

        const tag = node.tagName.toLowerCase();
        if (['script', 'style', 'iframe', 'object', 'svg', 'math'].includes(tag)) return '';
        const children = Array.from(node.childNodes).map(serialize).join('');
        if (!allowedTags.has(tag)) return children;

        const safeTag = tag === 'b' ? 'strong'
          : tag === 'i' ? 'em'
            : tag === 'del' ? 's'
              : /^h[12]$/.test(tag) ? 'h3'
                : tag;
        const alignment = ['left', 'center', 'right', 'justify'].includes(node.style.textAlign)
          ? ` style="text-align:${node.style.textAlign}"`
          : '';
        if (safeTag === 'br') return '<br>';
        return `<${safeTag}${alignment}>${children}</${safeTag}>`;
      };

      return Array.from(body.childNodes).map(serialize).join('');
    }

    function richTextToPlainText(html) {
      const normalizedHtml = normalizeRichTextHtml(html);
      const body = new DOMParser().parseFromString(normalizedHtml, 'text/html').body;
      const blockTags = new Set(['div', 'p', 'li', 'h1', 'h2', 'h3', 'blockquote']);
      const extractText = (node) => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
        if (node.nodeType !== Node.ELEMENT_NODE) return '';
        if (node.tagName === 'BR') return '\n';
        const text = Array.from(node.childNodes).map(extractText).join('');
        return blockTags.has(node.tagName.toLowerCase()) ? `${text}\n` : text;
      };
      return Array.from(body.childNodes).map(extractText).join('').replace(/\n{3,}/g, '\n\n').trim();
    }

    function renderRichText(html) {
      const body = new DOMParser().parseFromString(normalizeRichTextHtml(html), 'text/html').body;
      const allowedTags = new Set([
        'strong', 'b', 'em', 'i', 'u', 's', 'del', 'p', 'div', 'br',
        'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3'
      ]);
      const blockedTags = new Set(['script', 'style', 'iframe', 'object', 'svg', 'math']);

      const renderNode = (node, key) => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent;
        if (node.nodeType !== Node.ELEMENT_NODE) return null;

        const tag = node.tagName.toLowerCase();
        if (blockedTags.has(tag)) return null;
        if (tag === 'br') return <br key={key} />;
        const children = Array.from(node.childNodes).map((child, index) => renderNode(child, `${key}-${index}`));
        if (!allowedTags.has(tag)) return children;

        const Component = tag === 'b' ? 'strong'
          : tag === 'i' ? 'em'
            : tag === 'del' ? 's'
              : /^h[123]$/.test(tag) ? 'h3'
                : tag;
        const textAlign = ['left', 'center', 'right', 'justify'].includes(node.style.textAlign)
          ? node.style.textAlign
          : undefined;
        return (
          <Component key={key} style={textAlign ? { textAlign } : undefined}>
            {children}
          </Component>
        );
      };

      return Array.from(body.childNodes).map((node, index) => renderNode(node, `article-${index}`));
    }

    function RichTextEditor({ value, onChange, placeholder, onBlur, toolbarOnFocus = false }) {
      const editorRef = useRef(null);
      const [isFocused, setIsFocused] = useState(false);
      const toolbarItems = [
        { label: 'B', title: 'Bold', command: 'bold', className: 'font-bold' },
        { label: 'I', title: 'Italic', command: 'italic', className: 'italic' },
        { label: 'U', title: 'Underline', command: 'underline', className: 'underline' },
        { label: 'S', title: 'Strikethrough', command: 'strikeThrough', className: 'line-through' },
        { label: 'H', title: 'Heading', command: 'formatBlock', value: 'h3', className: 'font-bold' },
        { label: 'P', title: 'Paragraph', command: 'formatBlock', value: 'p' },
        { label: '• ≡', title: 'Bulleted list', command: 'insertUnorderedList' },
        { label: '1. ≡', title: 'Numbered list', command: 'insertOrderedList' },
        { label: '≡', title: 'Align left', command: 'justifyLeft' },
        { label: '☷', title: 'Align center', command: 'justifyCenter' },
        { label: '☰', title: 'Align right', command: 'justifyRight' }
      ];

      useEffect(() => {
        const content = normalizeRichTextHtml(value);
        if (editorRef.current && normalizeRichTextHtml(editorRef.current.innerHTML) !== content) {
          editorRef.current.innerHTML = content;
        }
      }, [value]);

      const applyFormat = (command, commandValue) => {
        editorRef.current?.focus();
        document.execCommand(command, false, commandValue || null);
        onChange(editorRef.current?.innerHTML || '');
      };

      return (
        <div className="overflow-hidden rounded-xl border border-amber-300 bg-white dark:bg-nightCard">
          {(!toolbarOnFocus || isFocused) && (
            <div className="flex flex-wrap gap-1 border-b border-amber-200 p-1.5 dark:border-emerald-800" role="toolbar" aria-label="Text formatting">
              {toolbarItems.map(item => (
                <button
                  key={item.title}
                  type="button"
                  title={item.title}
                  aria-label={item.title}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => applyFormat(item.command, item.value)}
                  className={`min-w-8 rounded-md px-2 py-1.5 text-xs text-slate-700 hover:bg-amber-100 dark:text-slate-100 dark:hover:bg-emerald-900 ${item.className || ''}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-label={placeholder}
            aria-multiline="true"
            data-placeholder={placeholder}
            onFocus={() => setIsFocused(true)}
            onInput={event => onChange(event.currentTarget.innerHTML)}
            onBlur={event => {
              setIsFocused(false);
              onBlur?.(event);
            }}
            onPaste={event => {
              event.preventDefault();
              document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
            }}
            className="rich-text-content min-h-28 whitespace-pre-wrap px-3 py-2 text-xs outline-none empty:before:content-[attr(data-placeholder)] empty:before:text-slate-400"
          />
        </div>
      );
    }

    // ==================== 6. MAIN REACT APP ====================
    function IslamicPortalApp() {
      const bootNow = new Date();
      const [uiLang, setUiLang] = useState(() => getAppValue('ip_ui_lang') || 'hi');
      const [darkMode, setDarkMode] = useState(false);
      const [isAdmin, setIsAdmin] = useState(false);

      const [showUnlockModal, setShowUnlockModal] = useState(false);
      const [unlockInput, setUnlockInput] = useState('');
      const [toast, setToast] = useState(null);

      // PWA Install Prompt
      const [deferredInstallPrompt, setDeferredInstallPrompt] = useState(null);
      const [showInstallGuideModal, setShowInstallGuideModal] = useState(false);

      // Navigation
      const [activeTab, setActiveTab] = useState('home');
      const [globalSearch, setGlobalSearch] = useState('');

      // Location & GPS State
      const [cityKey, setCityKey] = useState('delhi');
      const [gpsLocation, setGpsLocation] = useState(() => {
        try { return JSON.parse(getAppValue('ip_saved_gps') || 'null'); } catch { return null; }
      });
      const [gpsStatus, setGpsStatus] = useState('📍 नई दिल्ली (28.6139, 77.2090)');
      const [gpsLoading, setGpsLoading] = useState(false);
      const [isHanafi, setIsHanafi] = useState(true);
      const [hijriOffset, setHijriOffset] = useState(() => parseInt(getAppValue('ip_hijri_offset') || '0', 10));
      const [nowTime, setNowTime] = useState(new Date());
      const [aiConfigured, setAiConfigured] = useState(false);
      const [aiProviders, setAiProviders] = useState({ gemini: false, groq: false });
      const [aiProviderPreference, setAiProviderPreference] = useState(() => {
        const savedProvider = getAppValue('ip_ai_provider');
        return ['auto', 'gemini', 'groq'].includes(savedProvider) ? savedProvider : 'auto';
      });
      const [contentMode, setContentMode] = useState(() => getAppValue('ip_content_mode') || 'auto');
      const [aiLoadingField, setAiLoadingField] = useState('');

      // Today's Topic, Ayat & Hadith States
      const [topicsPool, setTopicsPool] = useState(() => {
        try { return JSON.parse(getAppValue('ip_topics_pool') || 'null') || INITIAL_TOPICS; } catch { return INITIAL_TOPICS; }
      });
      const [activeTopicIdx, setActiveTopicIdx] = useState(() => parseInt(getAppValue('ip_active_topic_idx') || '0', 10));
      const [studioQuery, setStudioQuery] = useState('');
      const [studioForm, setStudioForm] = useState({
        catHi: '', catUr: '', catEn: '',
        titleHi: '', titleUr: '', titleEn: '',
        detailHi: '', detailUr: '', detailEn: '',
        takeawayHi: '', takeawayUr: '', takeawayEn: ''
      });

      const [dailyAyat, setDailyAyat] = useState(() => {
        try { return JSON.parse(getAppValue('ip_daily_ayat') || 'null') || DEFAULT_DAILY_AYAT; } catch { return DEFAULT_DAILY_AYAT; }
      });
      const [ayatTopicPrompt, setAyatTopicPrompt] = useState('');
      const [editingAyat, setEditingAyat] = useState(false);

      const [dailyHadith, setDailyHadith] = useState(() => {
        try { return JSON.parse(getAppValue('ip_daily_hadith') || 'null') || DEFAULT_DAILY_HADITH; } catch { return DEFAULT_DAILY_HADITH; }
      });
      const [hadithTopicPrompt, setHadithTopicPrompt] = useState('');
      const [editingHadith, setEditingHadith] = useState(false);

      // Jantri & Calendar Unlimited Year Controls
      const [jantriYear, setJantriYear] = useState(bootNow.getFullYear());
      const [jantriMonth, setJantriMonth] = useState(bootNow.getMonth());
      const [jantriFullYear, setJantriFullYear] = useState(false);

      const [calMode, setCalMode] = useState('english');
      const [calYear, setCalYear] = useState(bootNow.getFullYear());
      const [calMonth, setCalMonth] = useState(bootNow.getMonth());
      const [festivals, setFestivals] = useState(() => {
        try { return JSON.parse(getAppValue('ip_festivals') || 'null') || INITIAL_FESTIVALS; } catch { return INITIAL_FESTIVALS; }
      });

      // Family Tree
      const [familyTreeData, setFamilyTreeData] = useState(loadFamilyTree);
      const [selectedTreeNode, setSelectedTreeNode] = useState(() => {
        const stageIndex = 2;
        const nodeIndex = familyTreeData.lineageStages[stageIndex].nodes.length - 1;
        return { ...familyTreeData.lineageStages[stageIndex].nodes[nodeIndex], kind: 'lineage', stageIndex, nodeIndex };
      });
      const [treeEditDraft, setTreeEditDraft] = useState(null);
      const [treeSaving, setTreeSaving] = useState(false);

      // Monthly Excel Sheet & Important Topics Sheet (Includes dedicated "attachment" column for Photo / PDF / Text upload)
      const [excelCols, setExcelCols] = useState(() => {
        const defaultCols = [
          { key: 'sr', label: { hi: 'क्रम', ur: 'نمبر', en: 'Sr.' } },
          { key: 'month', label: { hi: 'महीना', ur: 'مہینہ', en: 'Month' } },
          { key: 'date', label: { hi: 'तारीख', ur: 'تاریخ', en: 'Date' } },
          { key: 'topic', label: { hi: 'टॉपिक', ur: 'ٹاپک', en: 'Topic' } },
          { key: 'desc', label: { hi: 'विस्तृत विवरण (Description)', ur: 'تفصیلی وضاحت', en: 'Detailed Description' } },
          { key: 'attachment', label: { hi: 'फ़ाइल / फोटो / PDF', ur: 'فائل / تصویر / PDF', en: 'File / Photo / PDF' } },
          { key: 'video', label: { hi: 'वीडियो लिंक', ur: 'ویڈیو لنک', en: 'Video Link' } },
          { key: 'book', label: { hi: 'किताब / वेब लिंक', ur: 'کتاب / ویب لنک', en: 'Book / Web Link' } }
        ];
        try {
          const saved = JSON.parse(getAppValue('ip_excel_cols_v2') || 'null');
          return saved || defaultCols;
        } catch { return defaultCols; }
      });

      const [excelRows, setExcelRows] = useState(() => {
        const defaultRows = [
          {
            id: 1,
            sr: { hi: '1', ur: '1', en: '1' },
            month: { hi: 'रमज़ान (9वाँ महीना)', ur: 'رمضان (نواں مہینہ)', en: 'Ramadan (9th Month)' },
            date: { hi: '1 रमज़ान', ur: '1 رمضان', en: '1 Ramadan' },
            topic: { hi: 'रोज़े के अहकाम और क़ुरआन की तिलावत', ur: 'روزے کے احکام اور قرآن کی تلاوت', en: 'Rules of Fasting & Quran Recitation' },
            desc: { hi: 'सहरी, इफ़्तार, तरावीह, सदक़ा-ए-फ़ित्र और ज़कात के ज़रूरी मसाइल तथा रमज़ान में क़ुरआन मजीद की तिलावत की फ़ज़ीलत का संपूर्ण विवरण।', ur: 'سحری، افطار، تراवीح، صدقہ فطر اور زکوٰۃ کے ضروری مسائل اور رمضان میں قرآن مجید کی تلاوت کی فضیلت کی مکمل تفصیل۔', en: 'Comprehensive guidance on Sehri, Iftar, Taraweeh, Zakat al-Fitr, and the blessings of reciting the Holy Quran.' },
            attachment: null,
            video: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
            book: 'https://quran.com'
          },
          {
            id: 2,
            sr: { hi: '2', ur: '2', en: '2' },
            month: { hi: 'रज्जब (7वाँ महीना)', ur: 'رجب (ساتواں مہینہ)', en: 'Rajab (7th Month)' },
            date: { hi: '27 रज्जब', ur: '27 رجب', en: '27 Rajab' },
            topic: { hi: 'शब-ए-मेराज और नमाज़ का तोहफ़ा', ur: 'شبِ معراج اور نماز کا تحفہ', en: 'Shab-e-Miraj & Gift of Salah' },
            desc: { hi: 'मेराज के मुबारक सफ़र का ऐतिहासिक वाक़िया, मस्जिद-ए-अक़्सा से आसमानों तक की सैर और पाँच वक्त की नमाज़ की अहमियत।', ur: 'معراج کے مبارک سفر کا تاریخی واقعہ، مسجد اقصیٰ سے آسمانوں تک کی سیر اور پانچ وقت کی نماز کی اہمیت۔', en: 'Historical account of Al-Isra wal-Miraj and the gift of five daily prayers.' },
            attachment: null,
            video: '',
            book: 'https://sunnah.com'
          }
        ];
        try {
          return JSON.parse(getAppValue('ip_excel_rows_v2') || 'null') || defaultRows;
        } catch { return defaultRows; }
      });
      const [excelFilter, setExcelFilter] = useState('');
      const [editingExcelId, setEditingExcelId] = useState(null);

      const [impCols, setImpCols] = useState(() => {
        const defaultCols = [
          { key: 'sr', label: { hi: 'क्रम', ur: 'نمبر', en: 'Sr.' } },
          { key: 'category', label: { hi: 'श्रेणी', ur: 'زمرہ', en: 'Category' } },
          { key: 'topic', label: { hi: 'महत्वपूर्ण विषय', ur: 'اہم موضوع', en: 'Important Topic' } },
          { key: 'desc', label: { hi: 'विस्तृत विवरण (Detailed Explanation)', ur: 'تفصیلی وضاحت', en: 'Detailed Explanation' } },
          { key: 'attachment', label: { hi: 'फ़ाइल / फोटो / PDF', ur: 'فائل / تصویر / PDF', en: 'File / Photo / PDF' } },
          { key: 'video', label: { hi: 'वीडियो लिंक', ur: 'ویڈیو لنک', en: 'Video Link' } },
          { key: 'book', label: { hi: 'किताब / संदर्भ लिंक', ur: 'کتاب / حوالہ لنک', en: 'Book / Reference Link' } }
        ];
        try {
          return JSON.parse(getAppValue('ip_imp_cols_v2') || 'null') || defaultCols;
        } catch { return defaultCols; }
      });

      const [impRows, setImpRows] = useState(() => {
        const defaultRows = [
          {
            id: 101,
            sr: { hi: '1', ur: '1', en: '1' },
            category: { hi: 'अक़ीदा व तौहीद', ur: 'عقیدہ و توحید', en: 'Faith & Tawheed' },
            topic: { hi: 'इस्लाम के पाँच बुनियादी स्तंभ (अर्कान-ए-इस्लाम)', ur: 'اسلام کے پانچ بنیادی ستون (ارکانِ اسلام)', en: 'The Five Pillars of Islam' },
            desc: { hi: 'कलिमा-ए-तय्यिबा, पाँच वक्त की नमाज़, ज़कात, रमज़ान के रोज़े और हज-ए-बैतुल्लाह का संपूर्ण संक्षिप्त और प्रामाणिक परिचय।', ur: 'کلمہ طیبہ، پانچ وقت کی نماز، زکوٰۃ، رمضان کے روزے اور حج بیت اللہ کا مکمل اور مستند تعارف۔', en: 'Complete authentic overview of Shahadah, five daily prayers (Salah), Zakah, Fasting in Ramadan, and Hajj pilgrimage.' },
            attachment: null,
            video: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
            book: 'https://quran.com'
          },
          {
            id: 102,
            sr: { hi: '2', ur: '2', en: '2' },
            category: { hi: 'सीरत-उन-नबी ﷺ', ur: 'سیرت النبی ﷺ', en: 'Seerah of Prophet ﷺ' },
            topic: { hi: 'हुज़ूर सल्लल्लाहु अलैहि वसल्लम के अख़लाक़ और रहमतुल-लिल-आलमीन', ur: 'حضور صلی اللہ علیہ وسلم کے اخلاق اور رحمۃ للعالمین', en: 'Noble Character of Prophet Muhammad ﷺ' },
            desc: { hi: 'सच्चाई, अमानतदारी, पड़ोसियों के हुक़ूक़, यतीमों व ग़रीबों से मोहब्बत और तमाम इंसानियत के लिए रहमत बनने की तालीमात।', ur: 'سچائی، امانت داری، پڑوسیوں کے حقوق، یتیموں اور غریبوں سے محبت اور تمام انسانیت کے لیے رحمت بننے کی تعلیمات۔', en: 'Teachings on truthfulness, trustworthiness, rights of neighbors, and mercy to all creation.' },
            attachment: null,
            video: '',
            book: 'https://sunnah.com/riyadussalihin'
          }
        ];
        try {
          return JSON.parse(getAppValue('ip_imp_rows_v2') || 'null') || defaultRows;
        } catch { return defaultRows; }
      });
      const [impFilter, setImpFilter] = useState('');
      const [editingImpId, setEditingImpId] = useState(null);
      const sheetRowsRef = useRef({
        ip_excel_rows_v2: excelRows,
        ip_imp_rows_v2: impRows
      });
      const columnResizeRef = useRef(null);
      const translationTimersRef = useRef(new Map());
      const translationVersionsRef = useRef(new Map());
      const dirtyTranslationCellsRef = useRef(new Set());

      useEffect(() => () => {
        translationTimersRef.current.forEach(timer => clearTimeout(timer));
      }, []);
      useEffect(() => {
        sheetRowsRef.current.ip_excel_rows_v2 = excelRows;
        sheetRowsRef.current.ip_imp_rows_v2 = impRows;
      }, [excelRows, impRows]);

      // Library State (Persistent + Working Add Book/Photo/PDF/Text Upload Form)
      const [libraryItems, setLibraryItems] = useState(() => {
        try {
          return JSON.parse(getAppValue('ip_library_items_v2') || 'null') || DEFAULT_LIBRARY_ITEMS;
        } catch { return DEFAULT_LIBRARY_ITEMS; }
      });
      const [libSearch, setLibSearch] = useState('');
      const [showLibAddForm, setShowLibAddForm] = useState(false);
      const [editingLibId, setEditingLibId] = useState(null);
      const [librarySaving, setLibrarySaving] = useState(false);
      const [libForm, setLibForm] = useState({
        titleHi: '', titleUr: '', titleEn: '',
        author: '',
        categoryHi: 'इस्लामी किताब', categoryUr: 'اسلامی کتاب', categoryEn: 'Islamic Book',
        descHi: '', descUr: '', descEn: '',
        linkUrl: '',
        youtubeUrl: '',
        uploadedFile: null
      });

      // Word, Notepad, Compass, Contacts, Secret Meeting
      const initialWordDocs = [
        { id: 1, title: 'जुमा के ख़ुत्बे के मुख्य बिंदु / Friday Khutbah Points', date: '16 Dec 2026', body: 'इस्लाम में अमानतदारी, वादा पूरा करने और पड़ोसियों के साथ हुस्ने-सुलूक पर बहुत ज़ोर दिया गया है।' }
      ];
      const [wordDocs, setWordDocs] = useState(() => {
        try { return JSON.parse(getAppValue('ip_word_docs') || 'null') || initialWordDocs; } catch { return initialWordDocs; }
      });
      const [newDocTitle, setNewDocTitle] = useState('');
      const [newDocBody, setNewDocBody] = useState('');

      const initialNotes = [
        { id: 1, author: 'हाफ़िज़ अब्दुर्रहमान', date: '16 Dec 2026', text: 'अल्लाह तआला हमें पाँचों वक्त की नमाज़ बा-जमाअत अदा करने की तौफ़ीक़ अता फ़रमाए। आमीन।', approved: true }
      ];
      const [notes, setNotes] = useState(initialNotes);
      const [noteAuthor, setNoteAuthor] = useState('');
      const [noteText, setNoteText] = useState('');
      const [contactMessages, setContactMessages] = useState([]);

      const [tasbih, setTasbih] = useState(0);
      const [compassHeading, setCompassHeading] = useState(null);
      const [compassStatus, setCompassStatus] = useState('idle');
      const compassSensorListenerRef = useRef(null);
      const compassSensorTimeoutRef = useRef(null);
      const compassRequestIdRef = useRef(0);

      useEffect(() => () => {
        const listener = compassSensorListenerRef.current;
        if (listener) {
          window.removeEventListener('deviceorientation', listener);
          window.removeEventListener('deviceorientationabsolute', listener);
        }
        if (compassSensorTimeoutRef.current) clearTimeout(compassSensorTimeoutRef.current);
      }, []);

      const [contacts] = useState([
        { id: 1, name: 'मौलाना क़ारी इरफ़ान क़ासमी', role: 'इमाम व ख़तीब, मरकज़ी मस्जिद', phone: '+91 98110-44556' },
        { id: 2, name: 'इस्लामिक तालीमी हेल्पडेस्क', role: 'दीनी किताबें व मसाइल मार्गदर्शन', phone: '+91 98765-11223' }
      ]);

      const initialSecretMembers = [
        { id: 1, name: 'हाजी मोहम्मद सलीम', phone: '919811000001' },
        { id: 2, name: 'मौलाना तारिक़ अनवर', phone: '919811000002' },
        { id: 3, name: 'डॉ. फ़ैज़ान अहमद', phone: '919811000003' }
      ];
      const [secretMembers, setSecretMembers] = useState(() => {
        try { return JSON.parse(getAppValue('ip_secret_members') || 'null') || initialSecretMembers; } catch { return initialSecretMembers; }
      });
      const initialMeetingDetails = {
        title: 'मासिक इस्लामी कमेटी मीटिंग',
        date: '2026-12-20',
        time: '08:30 PM',
        location: 'Central Masjid Hall / WhatsApp Group'
      };
      const [meetingDetails, setMeetingDetails] = useState(() => {
        try { return { ...initialMeetingDetails, ...JSON.parse(getAppValue('ip_secret_meeting') || 'null') }; } catch { return initialMeetingDetails; }
      });
      const { title: mtgTitle, date: mtgDate, time: mtgTime, location: mtgLoc } = meetingDetails;
      const setMeetingField = (field, value) => {
        const next = { ...meetingDetails, [field]: value };
        setMeetingDetails(next);
        setAppValue('ip_secret_meeting', JSON.stringify(next));
      };

      // Universal In-Page Media / File / Photo / PDF / Text Viewer Modal
      const [mediaModal, setMediaModal] = useState(null);

      // Helper for trilingual values
      const tVal = (val) => {
        if (val === null || val === undefined) return '';
        if (typeof val === 'string') return val;
        return val[uiLang] || val.hi || val.en || val.ur || '';
      };

      const notify = (msg, isErr = false) => {
        setToast({ msg, isErr });
        setTimeout(() => setToast(null), 3600);
      };

      const translateText = async (text, sourceLanguage = uiLang) => {
        const languageNames = { hi: 'Hindi', ur: 'Urdu', en: 'English' };
        if (!Object.hasOwn(languageNames, sourceLanguage)) {
          throw new Error('Choose Hindi, Urdu, or English before translating.');
        }
        if (text.length > 6000) {
          throw new Error('Text is too long to auto-translate. Keep it under 6,000 characters.');
        }
        const prompt = `Translate the following text from ${languageNames[sourceLanguage]} into Hindi, Urdu, and English. Preserve the meaning, names, Islamic terms, honorifics, URLs, numbers, and line breaks. Return the original wording unchanged for the ${languageNames[sourceLanguage]} field. Return only the requested translations, without commentary. Text: ${JSON.stringify(text)}`;
        const { data } = await generateStructured('translation', prompt, aiProviderPreference);
        if (['hi', 'ur', 'en'].some(language => typeof data[language] !== 'string' || !data[language].trim())) {
          throw new Error('The translation service returned an empty translation.');
        }
        return { ...data, [sourceLanguage]: text };
      };

      const detectTextLanguage = (text) => {
        if (/[\u0900-\u097f]/u.test(text)) return 'hi';
        if (/[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/u.test(text)) return 'ur';
        if (/[a-z]/iu.test(text)) return 'en';
        return uiLang;
      };

      const selectFamilyTreeNode = (node, selection) => {
        setSelectedTreeNode({ ...node, ...selection });
        setTreeEditDraft(isAdmin ? { name: node.name, bio: node.bio } : null);
      };

      const saveFamilyTreeNode = async () => {
        if (!treeEditDraft?.name?.trim()) {
          notify('Enter a name for this family member.', true);
          return;
        }
        setTreeSaving(true);
        const updatedNode = {
          name: treeEditDraft.name.trim(),
          bio: treeEditDraft.bio.trim()
        };
        let nextTree;

        if (selectedTreeNode.kind === 'lineage') {
          const stage = familyTreeData.lineageStages[selectedTreeNode.stageIndex];
          if (!stage?.nodes[selectedTreeNode.nodeIndex]) {
            setTreeSaving(false);
            notify('Select a family member before saving.', true);
            return;
          }
          nextTree = {
            ...familyTreeData,
            lineageStages: familyTreeData.lineageStages.map((item, stageIndex) => stageIndex === selectedTreeNode.stageIndex
              ? {
                  ...item,
                  nodes: item.nodes.map((node, nodeIndex) => nodeIndex === selectedTreeNode.nodeIndex ? updatedNode : node)
                }
              : item)
          };
        } else if (selectedTreeNode.kind === 'wife') {
          nextTree = {
            ...familyTreeData,
            wives: familyTreeData.wives.map((node, index) => index === selectedTreeNode.nodeIndex ? updatedNode : node)
          };
        } else if (selectedTreeNode.kind === 'child') {
          nextTree = {
            ...familyTreeData,
            children: familyTreeData.children.map((node, index) => index === selectedTreeNode.nodeIndex ? updatedNode : node)
          };
        } else {
          setTreeSaving(false);
          notify('Select a family member before saving.', true);
          return;
        }

        try {
          setFamilyTreeData(nextTree);
          setAppValue('ip_family_tree', JSON.stringify(nextTree));
          await flushAppState();
          setSelectedTreeNode({ ...selectedTreeNode, ...updatedNode });
          setTreeEditDraft(null);
          notify('Family tree member saved.');
        } catch (error) {
          notify(error.message, true);
        } finally {
          setTreeSaving(false);
        }
      };

      useEffect(() => {
        let mounted = true;
        apiRequest('/api/health')
          .then(({ aiConfigured: configured, aiProviders: providers }) => {
            if (mounted) {
              setAiConfigured(configured);
              setAiProviders(providers);
            }
          })
          .catch((error) => console.error('Could not read server configuration:', error));
        apiRequest('/api/admin/session')
          .then(({ authenticated }) => {
            if (!mounted) return;
            setIsAdmin(authenticated);
            notifyAdminSession(authenticated).catch((error) => {
              console.error('Could not initialize MongoDB session state:', error);
            });
          })
          .catch((error) => console.error('Could not check admin session:', error));
        return () => { mounted = false; };
      }, []);

      useEffect(() => {
        const handlePersistenceError = (event) => notify(event.detail, true);
        window.addEventListener('app:persistence-error', handlePersistenceError);
        return () => window.removeEventListener('app:persistence-error', handlePersistenceError);
      }, []);

      useEffect(() => {
        const handleMongoState = (event) => {
          const savedGps = event.detail.ip_saved_gps;
          if (typeof savedGps === 'string') {
            try {
              setGpsLocation(JSON.parse(savedGps));
            } catch (error) {
              console.error('Could not read the saved GPS setting:', error);
            }
          }
          const savedWordDocs = event.detail.ip_word_docs;
          if (typeof savedWordDocs === 'string') {
            try {
              setWordDocs(JSON.parse(savedWordDocs));
            } catch (error) {
              console.error('Could not read saved articles:', error);
            }
          }
          const savedMembers = event.detail.ip_secret_members;
          if (typeof savedMembers === 'string') {
            try {
              setSecretMembers(JSON.parse(savedMembers));
            } catch (error) {
              console.error('Could not read saved members:', error);
            }
          }
          const savedMeeting = event.detail.ip_secret_meeting;
          if (typeof savedMeeting === 'string') {
            try {
              setMeetingDetails({ ...initialMeetingDetails, ...JSON.parse(savedMeeting) });
            } catch (error) {
              console.error('Could not read saved meeting details:', error);
            }
          }
          const savedFamilyTree = event.detail.ip_family_tree;
          if (typeof savedFamilyTree === 'string') {
            try {
              const loadedTree = mergeFamilyTree(JSON.parse(savedFamilyTree));
              setFamilyTreeData(loadedTree);
              setSelectedTreeNode(current => {
                const node = current.kind === 'lineage'
                  ? loadedTree.lineageStages[current.stageIndex]?.nodes[current.nodeIndex]
                  : current.kind === 'wife'
                    ? loadedTree.wives[current.nodeIndex]
                    : current.kind === 'child'
                      ? loadedTree.children[current.nodeIndex]
                      : null;
                return node ? { ...current, ...node } : current;
              });
              setTreeEditDraft(null);
            } catch (error) {
              console.error('Could not read saved family tree:', error);
            }
          }
        };
        window.addEventListener('app:mongodb-state-loaded', handleMongoState);
        return () => window.removeEventListener('app:mongodb-state-loaded', handleMongoState);
      }, []);

      useEffect(() => {
        let mounted = true;
        apiRequest('/api/communitynotes')
          .then(({ notes: savedNotes }) => {
            if (mounted) setNotes(savedNotes.length ? savedNotes : initialNotes);
          })
          .catch((error) => {
            if (mounted) notify(error.message, true);
          });
        return () => { mounted = false; };
      }, [isAdmin]);

      useEffect(() => {
        if (!isAdmin) {
          setContactMessages([]);
          return undefined;
        }
        let mounted = true;
        apiRequest('/api/contacts')
          .then(({ contacts: savedContacts }) => {
            if (mounted) setContactMessages(savedContacts);
          })
          .catch((error) => {
            if (mounted) notify(error.message, true);
          });
        return () => { mounted = false; };
      }, [isAdmin]);

      useEffect(() => {
        if (isAdmin && !getAppValue('ip_secret_members')) {
          setAppValue('ip_secret_members', JSON.stringify(secretMembers));
        }
      }, [isAdmin]);

      const saveLibraryList = (nextList) => {
        setLibraryItems(nextList);
        setAppValue('ip_library_items_v2', JSON.stringify(nextList));
      };

      // Capture Browser PWA Install Prompt
      useEffect(() => {
        const handler = (e) => {
          e.preventDefault();
          setDeferredInstallPrompt(e);
        };
        window.addEventListener('beforeinstallprompt', handler);
        return () => window.removeEventListener('beforeinstallprompt', handler);
      }, []);

      const triggerInstallApp = async () => {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          const { outcome } = await deferredInstallPrompt.userChoice;
          if (outcome === 'accepted') notify('App installed successfully!');
          setDeferredInstallPrompt(null);
        } else {
          setShowInstallGuideModal(true);
        }
      };

      // Sync language direction & HTML attributes
      useEffect(() => {
        document.documentElement.lang = uiLang;
        document.documentElement.dir = uiLang === 'ur' ? 'rtl' : 'ltr';
      }, [uiLang]);

      useEffect(() => {
        if (darkMode) document.documentElement.classList.add('dark');
        else document.documentElement.classList.remove('dark');
      }, [darkMode]);

      // Live 1-second Clock
      useEffect(() => {
        const timer = setInterval(() => setNowTime(new Date()), 1000);
        return () => clearInterval(timer);
      }, []);

      // Active Coordinates & Timezone (GPS or Selected City)
      const activeLoc = useMemo(() => {
        if (cityKey === 'gps' && gpsLocation) {
          return {
            name: { hi: `📍 ${gpsLocation.label}`, ur: `📍 ${gpsLocation.label}`, en: `📍 ${gpsLocation.label}` },
            lat: gpsLocation.lat,
            lng: gpsLocation.lng,
            tz: gpsLocation.tz,
            fajrAngle: 18,
            ishaAngle: 18
          };
        }
        return PRESET_CITIES[cityKey] || PRESET_CITIES.delhi;
      }, [cityKey, gpsLocation]);

      // Real Multi-Layer GPS Detection
      const detectLiveGPS = async (silent = false) => {
        setGpsLoading(true);
        if (!silent) setGpsStatus('📡 Detecting live GPS location...');

        const applyCoords = async (lat, lng, fallbackName = null) => {
          const tzHours = Number((-new Date().getTimezoneOffset() / 60).toFixed(2));
          let label = fallbackName;
          if (!label) {
            try {
              const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`);
              if (r.ok) {
                const j = await r.json();
                const place = j.city || j.locality || j.principalSubdivision || '';
                const country = j.countryName || '';
                if (place) label = country ? `${place}, ${country}` : place;
              }
            } catch {}
          }
          if (!label) label = `GPS (${lat.toFixed(3)}°, ${lng.toFixed(3)}°)`;
          const payload = { lat, lng, tz: tzHours, label };
          setGpsLocation(payload);
          setCityKey('gps');
          setGpsStatus(`📍 ${label} (${lat.toFixed(4)}, ${lng.toFixed(4)} • UTC${tzHours >= 0 ? '+' + tzHours : tzHours})`);
          setAppValue('ip_saved_gps', JSON.stringify(payload));
          setGpsLoading(false);
          if (!silent) notify(`GPS Updated: ${label}`);
        };

        const runIPFallback = async () => {
          try {
            const res = await fetch('https://get.geojs.io/v1/ip/geo.json');
            if (res.ok) {
              const d = await res.json();
              const lat = parseFloat(d.latitude);
              const lng = parseFloat(d.longitude);
              if (!isNaN(lat) && !isNaN(lng)) {
                const lbl = [d.city, d.region, d.country].filter(Boolean).join(', ');
                await applyCoords(lat, lng, lbl || 'Auto GPS');
                return;
              }
            }
          } catch {}
          setGpsLoading(false);
          if (!silent) notify('GPS blocked by browser; choose your city from the dropdown.', true);
        };

        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => applyCoords(pos.coords.latitude, pos.coords.longitude),
            () => runIPFallback(),
            { enableHighAccuracy: true, timeout: 7000, maximumAge: 60000 }
          );
        } else {
          runIPFallback();
        }
      };

      useEffect(() => {
        if (cityKey !== 'gps') {
          const c = PRESET_CITIES[cityKey] || PRESET_CITIES.delhi;
          setGpsStatus(`📍 ${tVal(c.name)} (${c.lat.toFixed(4)}, ${c.lng.toFixed(4)} • UTC${c.tz >= 0 ? '+' + c.tz : c.tz})`);
        } else if (gpsLocation) {
          setGpsStatus(`📍 ${gpsLocation.label} (${gpsLocation.lat.toFixed(4)}, ${gpsLocation.lng.toFixed(4)})`);
        }
      }, [cityKey, uiLang]);

      // Today's Prayer Timings & Accurate Next Prayer Countdown
      const todayPrayers = useMemo(() => {
        return calculateAstronomicalPrayers(
          activeLoc.lat, activeLoc.lng, activeLoc.tz,
          nowTime.getFullYear(), nowTime.getMonth(), nowTime.getDate(),
          activeLoc.fajrAngle, activeLoc.ishaAngle, isHanafi
        );
      }, [activeLoc, nowTime.getFullYear(), nowTime.getMonth(), nowTime.getDate(), isHanafi]);

      const nextPrayerInfo = useMemo(() => {
        const dict = I18N[uiLang];
        const t = todayPrayers.raw24;
        const schedule = [
          { key: 'fajr', name: dict.fajr, time24: t.fajr, time12: todayPrayers.fajr },
          { key: 'dhuhr', name: dict.dhuhr, time24: t.dhuhr, time12: todayPrayers.dhuhr },
          { key: 'asr', name: dict.asr, time24: t.asr, time12: todayPrayers.asr },
          { key: 'maghrib', name: dict.maghrib, time24: t.maghrib, time12: todayPrayers.maghrib },
          { key: 'isha', name: dict.isha, time24: t.isha, time12: todayPrayers.isha }
        ];

        for (const p of schedule) {
          const [hh, mm] = p.time24.split(':').map(Number);
          const target = new Date(nowTime.getFullYear(), nowTime.getMonth(), nowTime.getDate(), hh, mm, 0);
          if (target > nowTime) {
            const diff = Math.max(0, Math.floor((target - nowTime) / 1000));
            return { ...p, diffSec: diff };
          }
        }

        const tmrw = new Date(nowTime.getFullYear(), nowTime.getMonth(), nowTime.getDate() + 1);
        const tmrwCalc = calculateAstronomicalPrayers(
          activeLoc.lat, activeLoc.lng, activeLoc.tz,
          tmrw.getFullYear(), tmrw.getMonth(), tmrw.getDate(),
          activeLoc.fajrAngle, activeLoc.ishaAngle, isHanafi
        );
        const [fh, fm] = tmrwCalc.raw24.fajr.split(':').map(Number);
        const tmrwTarget = new Date(tmrw.getFullYear(), tmrw.getMonth(), tmrw.getDate(), fh, fm, 0);
        const diff = Math.max(0, Math.floor((tmrwTarget - nowTime) / 1000));
        return { key: 'fajr', name: dict.fajr, time24: tmrwCalc.raw24.fajr, time12: tmrwCalc.fajr, diffSec: diff };
      }, [todayPrayers, nowTime, uiLang, activeLoc, isHanafi]);

      const countdownStr = useMemo(() => {
        const s = nextPrayerInfo.diffSec;
        const hh = String(Math.floor(s / 3600)).padStart(2, '0');
        const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
        const ss = String(s % 60).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
      }, [nextPrayerInfo]);

      const qiblaBearing = useMemo(() => computeQiblaBearing(activeLoc.lat, activeLoc.lng), [activeLoc]);
      const qiblaDir = useMemo(() => getCardinalDirection(qiblaBearing), [qiblaBearing]);

      const topDates = useMemo(() => {
        const daysMap = {
          hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
          ur: ['اتوار', 'پیر', 'منگل', 'بدھ', 'جمعرات', 'جمعہ', 'ہفتہ'],
          en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
        };
        const monthsEn = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const hNow = gregorianToHijriDate(nowTime, hijriOffset);
        const hM = MONTHS_GUIDE[hNow.monthIdx];
        return {
          day: daysMap[uiLang][nowTime.getDay()],
          hijri: uiLang === 'ur' ? `${hNow.day} ${hM.ur} ${hNow.year} ہجری` : uiLang === 'en' ? `${hNow.day} ${hM.enName} ${hNow.year} AH` : `${hNow.day} ${hM.hi} ${hNow.year} हिजरी`,
          english: `${nowTime.getDate()} ${monthsEn[nowTime.getMonth()]} ${nowTime.getFullYear()}`,
          hindi: `${tVal(MONTHS_GUIDE[nowTime.getMonth()].hindiCal)}, ${nowTime.getDate()} ${monthsEn[nowTime.getMonth()]} ${nowTime.getFullYear()}`
        };
      }, [nowTime, uiLang, hijriOffset]);

      // ==================== AI GENERATORS ====================
      const generateAyatWithAI = async () => {
        setAiLoadingField('ayat');
        try {
          const focus = ayatTopicPrompt.trim() ? `related to "${ayatTopicPrompt.trim()}"` : `inspirational for daily life on ${topDates.english}`;
          const prompt = `Provide an authentic Quranic verse (Ayat) ${focus}. Include the Surah name and verse number in Hindi, Urdu, and English, the full Arabic text with Tashkeel, and clear faithful translations in Hindi, Urdu, and English.`;
          const { data: res, provider } = await generateStructured('ayat', prompt, aiProviderPreference);
          const updated = {
            ref: { hi: res.refHi, ur: res.refUr, en: res.refEn },
            arabic: res.arabic,
            trans: { hi: res.transHi, ur: res.transUr, en: res.transEn }
          };
          setDailyAyat(updated);
          setAppValue('ip_daily_ayat', JSON.stringify(updated));
          await flushAppState();
          notify(`✨ ${provider === 'groq' ? 'Groq AI' : 'Gemini AI'} generated Today's Quranic Ayat!`);
          return true;
        } catch (error) {
          notify(error.message, true);
          return false;
        } finally {
          setAiLoadingField('');
        }
      };

      const generateHadithWithAI = async () => {
        setAiLoadingField('hadith');
        try {
          const focus = hadithTopicPrompt.trim() ? `related to "${hadithTopicPrompt.trim()}"` : `from Sahih Bukhari or Sahih Muslim for daily moral reflection`;
          const prompt = `Provide an authentic Sahih Hadith ${focus}. Include the book and reference in Hindi, Urdu, and English, the original Arabic text with Tashkeel, and accurate translations in Hindi, Urdu, and English.`;
          const { data: res, provider } = await generateStructured('hadith', prompt, aiProviderPreference);
          const updated = {
            ref: { hi: res.refHi, ur: res.refUr, en: res.refEn },
            arabic: res.arabic,
            trans: { hi: res.transHi, ur: res.transUr, en: res.transEn }
          };
          setDailyHadith(updated);
          setAppValue('ip_daily_hadith', JSON.stringify(updated));
          await flushAppState();
          notify(`✨ ${provider === 'groq' ? 'Groq AI' : 'Gemini AI'} generated Today's Hadith!`);
          return true;
        } catch (error) {
          notify(error.message, true);
          return false;
        } finally {
          setAiLoadingField('');
        }
      };

      const generateTopicWithAI = async () => {
        setAiLoadingField('topic');
        try {
          const subject = studioQuery.trim() || 'Patience, Gratitude and Good Character in Islam';
          const prompt = `Create a comprehensive, inspiring Islamic daily topic/nasihat on "${subject}" in all three languages (Hindi, Urdu, English). Include category, title, detailed explanation (2-3 clear sentences), and a practical daily takeaway.`;
          const { data: res, provider } = await generateStructured('topic', prompt, aiProviderPreference);
          setStudioForm(res);
          const newTopicObj = {
            category: { hi: res.catHi, ur: res.catUr, en: res.catEn },
            topic: { hi: res.titleHi, ur: res.titleUr, en: res.titleEn },
            detail: { hi: res.detailHi, ur: res.detailUr, en: res.detailEn },
            takeaway: { hi: res.takeawayHi, ur: res.takeawayUr, en: res.takeawayEn }
          };
          const updated = [newTopicObj, ...topicsPool];
          setTopicsPool(updated);
          setActiveTopicIdx(0);
          setAppValue('ip_topics_pool', JSON.stringify(updated));
          setAppValue('ip_active_topic_idx', '0');
          await flushAppState();
          notify(`✨ ${provider === 'groq' ? 'Groq AI' : 'Gemini AI'} generated & published Today's Topic!`);
          return true;
        } catch (error) {
          notify(error.message, true);
          return false;
        } finally {
          setAiLoadingField('');
        }
      };

      useEffect(() => {
        if (contentMode !== 'auto' || !isAdmin || !aiConfigured) return;
        const todayStr = nowTime.toDateString();
        const lastRun = getAppValue('ip_ai_last_date');
        if (lastRun !== todayStr) {
          Promise.all([generateAyatWithAI(), generateHadithWithAI()])
            .then((results) => {
              if (results.every(Boolean)) {
                setAppValue('ip_ai_last_date', todayStr);
              }
            });
        }
      }, [contentMode, isAdmin, aiConfigured]);

      const loadCurrentTopicIntoStudio = () => {
        const cur = topicsPool[Math.min(activeTopicIdx, topicsPool.length - 1)] || topicsPool[0];
        setStudioForm({
          catHi: cur.category.hi || '', catUr: cur.category.ur || '', catEn: cur.category.en || '',
          titleHi: cur.topic.hi || '', titleUr: cur.topic.ur || '', titleEn: cur.topic.en || '',
          detailHi: cur.detail.hi || '', detailUr: cur.detail.ur || '', detailEn: cur.detail.en || '',
          takeawayHi: cur.takeaway?.hi || '', takeawayUr: cur.takeaway?.ur || '', takeawayEn: cur.takeaway?.en || ''
        });
      };

      const saveManualTopicFromStudio = async () => {
        const titleFallback = studioForm.titleHi || studioForm.titleUr || studioForm.titleEn;
        const detailFallback = studioForm.detailHi || studioForm.detailUr || studioForm.detailEn;
        if (!titleFallback.trim() || !detailFallback.trim()) return notify('Please enter at least one Title and Detail.', true);
        const newObj = {
          category: {
            hi: studioForm.catHi || studioForm.catEn || 'इस्लामी ज्ञान',
            ur: studioForm.catUr || studioForm.catEn || 'اسلامی علم',
            en: studioForm.catEn || studioForm.catHi || 'Islamic Knowledge'
          },
          topic: {
            hi: studioForm.titleHi || titleFallback,
            ur: studioForm.titleUr || titleFallback,
            en: studioForm.titleEn || titleFallback
          },
          detail: {
            hi: studioForm.detailHi || detailFallback,
            ur: studioForm.detailUr || detailFallback,
            en: studioForm.detailEn || detailFallback
          },
          takeaway: {
            hi: studioForm.takeawayHi || studioForm.takeawayEn || '',
            ur: studioForm.takeawayUr || studioForm.takeawayEn || '',
            en: studioForm.takeawayEn || studioForm.takeawayHi || ''
          }
        };
        const updated = [newObj, ...topicsPool];
        setTopicsPool(updated);
        setActiveTopicIdx(0);
        setAppValue('ip_topics_pool', JSON.stringify(updated));
        setAppValue('ip_active_topic_idx', '0');
        try {
          await flushAppState();
          notify('✅ Today\'s Topic saved and published!');
        } catch {
          // Persistence errors are shown by the shared persistence handler.
        }
      };

      const publishArticle = async () => {
        if (!newDocTitle.trim()) return;
        setAiLoadingField('article');
        try {
          const title = await translateText(newDocTitle.trim(), uiLang);
          const bodyText = richTextToPlainText(newDocBody).trim();
          const body = bodyText
            ? await translateText(bodyText, uiLang)
            : { hi: '', ur: '', en: '' };
          if (bodyText) body[uiLang] = newDocBody;
          const next = [
            { id: Date.now(), title, date: topDates.english, body },
            ...wordDocs
          ];
          setAppValue('ip_word_docs', JSON.stringify(next));
          await flushAppState();
          setWordDocs(next);
          setNewDocTitle('');
          setNewDocBody('');
          notify('Article translated and published in Hindi, Urdu, and English.');
        } catch (error) {
          notify(error.message, true);
        } finally {
          setAiLoadingField('');
        }
      };

      const submitCommunityNote = async (event) => {
        event.preventDefault();
        if (!noteText.trim()) return;
        try {
          const { note } = await apiRequest('/api/communitynotes', {
            method: 'POST',
            body: JSON.stringify({ author: noteAuthor || 'Visitor', text: noteText })
          });
          setNotes((current) => [note, ...current.filter((item) => item.id !== note.id)]);
          setNoteAuthor('');
          setNoteText('');
          notify(note.approved ? 'Note published and saved!' : 'Note saved for admin approval.');
        } catch (error) {
          notify(error.message, true);
        }
      };

      const approveCommunityNote = async (id) => {
        try {
          await apiRequest(`/api/communitynotes/${encodeURIComponent(id)}/approve`, {
            method: 'PUT'
          });
          setNotes((current) => current.map((note) =>
            note.id === id ? { ...note, approved: true } : note
          ));
          notify('Note approved and saved!');
        } catch (error) {
          notify(error.message, true);
        }
      };

      const submitContactMessage = async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        try {
          await apiRequest('/api/contacts', {
            method: 'POST',
            body: JSON.stringify({
              name: fields.get('name'),
              phone: fields.get('phone'),
              message: fields.get('message')
            })
          });
          form.reset();
          notify('Message saved in MongoDB for admin review.');
        } catch (error) {
          notify(error.message, true);
        }
      };

      // Admin Login Handler
      const handleUnlockSubmit = async () => {
        try {
          await apiRequest('/api/admin/verify', {
            method: 'POST',
            body: JSON.stringify({ code: unlockInput.trim() })
          });
          await notifyAdminSession(true);
          setIsAdmin(true);
          setShowUnlockModal(false);
          setUnlockInput('');
          loadCurrentTopicIntoStudio();
          notify(uiLang === 'ur' ? 'ایڈمن موڈ فعال ہو گیا!' : uiLang === 'en' ? 'Admin Mode Unlocked!' : 'एडमिन मोड सक्रिय हो गया!');
        } catch (error) {
          notify(error.message, true);
        }
      };

      const handleAdminLogout = async () => {
        try {
          await apiRequest('/api/admin/logout', { method: 'POST' });
        } catch (error) {
          notify(error.message, true);
        } finally {
          setIsAdmin(false);
          notifyAdminSession(false);
          setEditingAyat(false);
          setEditingHadith(false);
          setShowLibAddForm(false);
          if (activeTab === 'secret') setActiveTab('home');
        }
      };

      // Open Media / Web / Uploaded Photo / Uploaded PDF / Uploaded Text in In-Page Modal
      const openMedia = (title, rawUrl, desc = '', uploadedFile = null) => {
        if (uploadedFile && uploadedFile.dataUrl) {
          let fileUrl = uploadedFile.dataUrl;
          const isPdf = uploadedFile.mime === 'application/pdf' || /\.pdf$/i.test(uploadedFile.name);
          if (isPdf && fileUrl.startsWith('data:')) {
            const base64 = fileUrl.slice(fileUrl.indexOf(',') + 1);
            const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
            fileUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
          }
          setMediaModal({
            title: `${title} — ${uploadedFile.name}`,
            url: fileUrl,
            ytId: '',
            desc,
            uploadedFile
          });
          return;
        }
        const clean = normalizeUrl(rawUrl);
        const ytId = extractYouTubeId(clean);
        setMediaModal({ title, url: clean, ytId, desc, uploadedFile: null });
      };

      useEffect(() => {
        return () => {
          if (mediaModal?.url?.startsWith('blob:')) URL.revokeObjectURL(mediaModal.url);
        };
      }, [mediaModal]);

      // Library Add / Edit / File Upload Handlers
      const resetLibForm = () => {
        setLibForm({
          titleHi: '', titleUr: '', titleEn: '',
          author: '',
          categoryHi: 'इस्लामी किताब', categoryUr: 'اسلامی کتاب', categoryEn: 'Islamic Book',
          descHi: '', descUr: '', descEn: '',
          linkUrl: '',
          youtubeUrl: '',
          uploadedFile: null
        });
        setEditingLibId(null);
      };

      const handleLibraryFileSelect = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const parsed = await readUploadedFile(file);
          setLibForm(prev => ({
            ...prev,
            uploadedFile: parsed,
            titleHi: prev.titleHi || file.name.replace(/\.[^/.]+$/, ''),
            titleEn: prev.titleEn || file.name.replace(/\.[^/.]+$/, '')
          }));
          notify(`फ़ाइल तैयार है: ${parsed.name} (${parsed.sizeKB} KB)`);
        } catch (err) {
          notify(err.message, true);
        }
      };

      const handleLibrarySubmit = async (e) => {
        e.preventDefault();
        const fallbackTitle = libForm.titleHi || libForm.titleUr || libForm.titleEn || libForm.uploadedFile?.name;
        if (!fallbackTitle || !fallbackTitle.trim()) {
          return notify('कृपया किताब/फ़ाइल का नाम लिखें या फ़ाइल अपलोड करें।', true);
        }
        const locales = ['hi', 'ur', 'en'];
        const titleValues = { hi: libForm.titleHi.trim(), ur: libForm.titleUr.trim(), en: libForm.titleEn.trim() };
        const descValues = { hi: libForm.descHi.trim(), ur: libForm.descUr.trim(), en: libForm.descEn.trim() };
        const titleLanguage = titleValues[uiLang] ? uiLang : locales.find(language => titleValues[language]) || uiLang;
        const descLanguage = descValues[uiLang] ? uiLang : locales.find(language => descValues[language]);

        setLibrarySaving(true);
        try {
          const translatedTitle = await translateText(titleValues[titleLanguage] || fallbackTitle, titleLanguage);
          const translatedDesc = descLanguage
            ? await translateText(descValues[descLanguage], descLanguage)
            : {
                hi: 'इस्लामिक लाइब्रेरी सामग्री।',
                ur: 'اسلامی لائبریری مواد۔',
                en: 'Islamic library resource.'
              };
          const itemPayload = {
            id: editingLibId || Date.now(),
            title: translatedTitle,
            author: libForm.author || 'Islamic Portal Library',
            category: {
              hi: libForm.categoryHi || 'इस्लामी किताब',
              ur: libForm.categoryUr || 'اسلامی کتاب',
              en: libForm.categoryEn || 'Islamic Book'
            },
            desc: translatedDesc,
            linkUrl: libForm.linkUrl.trim(),
            youtubeUrl: libForm.youtubeUrl.trim(),
            uploadedFile: libForm.uploadedFile
          };

          if (editingLibId) {
            saveLibraryList(libraryItems.map(item => (item.id === editingLibId ? itemPayload : item)));
          } else {
            saveLibraryList([itemPayload, ...libraryItems]);
          }
          await flushAppState();
          notify(editingLibId ? '✅ किताब / फ़ाइल अपडेट हो गई!' : '✅ नई किताब / फ़ाइल लाइब्रेरी में जुड़ गई!');
          resetLibForm();
          setShowLibAddForm(false);
        } catch (error) {
          notify(error.message, true);
        } finally {
          setLibrarySaving(false);
        }
      };

      const stopCompassSensor = () => {
        compassRequestIdRef.current += 1;
        const listener = compassSensorListenerRef.current;
        if (listener) {
          window.removeEventListener('deviceorientation', listener);
          window.removeEventListener('deviceorientationabsolute', listener);
          compassSensorListenerRef.current = null;
        }
        if (compassSensorTimeoutRef.current) {
          clearTimeout(compassSensorTimeoutRef.current);
          compassSensorTimeoutRef.current = null;
        }
        setCompassHeading(null);
        setCompassStatus('idle');
      };

      const startCompassSensor = async () => {
        stopCompassSensor();
        const requestId = ++compassRequestIdRef.current;
        if (!window.isSecureContext) {
          setCompassStatus('insecure');
          return;
        }
        const OrientationEvent = window.DeviceOrientationEvent;
        if (!OrientationEvent) {
          setCompassStatus('unsupported');
          return;
        }

        setCompassStatus('waiting');
        try {
          if (typeof OrientationEvent.requestPermission === 'function') {
            const permission = await OrientationEvent.requestPermission();
            if (requestId !== compassRequestIdRef.current) return;
            if (permission !== 'granted') {
              setCompassStatus('denied');
              return;
            }
          }

          const handleOrientation = (event) => {
            const screenAngle = Number.isFinite(window.screen.orientation?.angle)
              ? window.screen.orientation.angle
              : Number.isFinite(window.orientation) ? window.orientation : 0;
            const heading = getCompassHeading(event, screenAngle);
            if (heading === null) return;
            setCompassHeading(heading);
            setCompassStatus('live');
            if (compassSensorTimeoutRef.current) {
              clearTimeout(compassSensorTimeoutRef.current);
              compassSensorTimeoutRef.current = null;
            }
          };

          if (requestId !== compassRequestIdRef.current) return;
          compassSensorListenerRef.current = handleOrientation;
          window.addEventListener('deviceorientationabsolute', handleOrientation, { passive: true });
          window.addEventListener('deviceorientation', handleOrientation, { passive: true });
          setCompassStatus('waiting');
          compassSensorTimeoutRef.current = setTimeout(() => {
            compassSensorTimeoutRef.current = null;
            if (compassSensorListenerRef.current === handleOrientation) {
              setCompassStatus('unsupported');
            }
          }, 7000);
        } catch {
          if (requestId === compassRequestIdRef.current) setCompassStatus('error');
        }
      };

      const dict = I18N[uiLang];
      const compassDisplayHeading = compassHeading ?? 0;
      const compassStatusMessage = compassStatus === 'live'
        ? `${dict.compassLive} · ${Math.round(compassHeading)}°`
        : dict[`compass${compassStatus[0].toUpperCase()}${compassStatus.slice(1)}`] || dict.compassError;
      const hint = (key) => dict.hints[key];
      const activeTopic = topicsPool[Math.min(activeTopicIdx, topicsPool.length - 1)] || topicsPool[0];
      const deleteActiveTopic = async () => {
        if (topicsPool.length <= 1) {
          notify('At least one topic must remain.', true);
          return;
        }
        const selectedIndex = Math.min(Math.max(activeTopicIdx, 0), topicsPool.length - 1);
        const selectedTopic = topicsPool[selectedIndex];
        if (!window.confirm(`Delete "${tVal(selectedTopic.topic)}" from Today's Topics?`)) return;

        const updated = topicsPool.filter((_, index) => index !== selectedIndex);
        const nextIndex = Math.min(selectedIndex, updated.length - 1);
        const nextTopic = updated[nextIndex];
        setTopicsPool(updated);
        setActiveTopicIdx(nextIndex);
        setStudioForm({
          catHi: nextTopic.category.hi || '', catUr: nextTopic.category.ur || '', catEn: nextTopic.category.en || '',
          titleHi: nextTopic.topic.hi || '', titleUr: nextTopic.topic.ur || '', titleEn: nextTopic.topic.en || '',
          detailHi: nextTopic.detail.hi || '', detailUr: nextTopic.detail.ur || '', detailEn: nextTopic.detail.en || '',
          takeawayHi: nextTopic.takeaway?.hi || '', takeawayUr: nextTopic.takeaway?.ur || '', takeawayEn: nextTopic.takeaway?.en || ''
        });
        setAppValue('ip_topics_pool', JSON.stringify(updated));
        setAppValue('ip_active_topic_idx', String(nextIndex));
        try {
          await flushAppState();
          notify('Today\'s topic deleted.');
        } catch {
          // Persistence errors are shown by the shared persistence handler.
        }
      };

      // ==================== RENDER HELPERS FOR SHEETS (WITH PHOTO / PDF / TEXT UPLOAD COLUMN) ====================
      const renderDynamicSheet = (cols, rows, setRows, storageKey, filterText, editingId, setEditingId, setCols, columnsStorageKey) => {
        const q = filterText.trim().toLowerCase();
        const visibleRows = q ? rows.filter(r => cols.some(c => c.key !== 'attachment' && tVal(r[c.key]).toLowerCase().includes(q))) : rows;
        const defaultColumnWidths = {
          sr: 80,
          category: 160,
          topic: 220,
          desc: 380,
          attachment: 200,
          video: 150,
          book: 180
        };
        const getMinimumColumnWidth = (column) => column.key.startsWith('c_') ? 160 : 80;
        const getColumnWidth = (column) => Number.isFinite(column.width)
          ? Math.max(getMinimumColumnWidth(column), Math.min(1000, column.width))
          : defaultColumnWidths[column.key] || 180;
        const updateColumnWidth = (key, width, persist = false) => {
          const nextCols = cols.map(column => column.key === key ? { ...column, width } : column);
          setCols(nextCols);
          if (persist) setAppValue(columnsStorageKey, JSON.stringify(nextCols));
        };

        const persistRows = (next) => {
          sheetRowsRef.current[storageKey] = next;
          setRows(next);
          try {
            setAppValue(storageKey, JSON.stringify(next));
          } catch {
            notify('Storage limit reached! Please use a smaller file (<3 MB).', true);
          }
        };

        const scheduleCellTranslation = (rowId, key, text, delay = 1000) => {
          const cellId = `${storageKey}:${rowId}:${key}`;
          const previousTimer = translationTimersRef.current.get(cellId);
          if (previousTimer) clearTimeout(previousTimer);

          const version = (translationVersionsRef.current.get(cellId) || 0) + 1;
          translationVersionsRef.current.set(cellId, version);
          const translationText = ['video', 'book', 'attachment'].includes(key)
            ? text
            : richTextToPlainText(text);
          if (!translationText.trim() || !/[\p{L}]/u.test(translationText)) {
            dirtyTranslationCellsRef.current.delete(cellId);
            translationTimersRef.current.delete(cellId);
            return;
          }

          dirtyTranslationCellsRef.current.add(cellId);
          const timer = setTimeout(async () => {
            translationTimersRef.current.delete(cellId);
            dirtyTranslationCellsRef.current.delete(cellId);

            try {
              const sourceLanguage = detectTextLanguage(translationText);
              const translations = await translateText(translationText, sourceLanguage);
              if (translationVersionsRef.current.get(cellId) !== version) return;

              const currentRows = sheetRowsRef.current[storageKey] || [];
              const currentRow = currentRows.find(row => row.id === rowId);
              const currentCell = currentRow?.[key];
              const currentText = typeof currentCell === 'object' && currentCell !== null
                ? currentCell[uiLang]
                : currentCell;
              if (!currentRow || currentText !== text) return;

              const translatedRows = currentRows.map(row => {
                if (row.id !== rowId) return row;
                const currentValue = typeof row[key] === 'object' && row[key] !== null
                  ? row[key]
                  : { hi: row[key] || '', ur: row[key] || '', en: row[key] || '' };
                return {
                  ...row,
                  [key]: {
                    ...currentValue,
                    hi: translations.hi,
                    ur: translations.ur,
                    en: translations.en,
                    [sourceLanguage]: text
                  }
                };
              });
              persistRows(translatedRows);
            } catch (error) {
              if (translationVersionsRef.current.get(cellId) === version) {
                notify(error.message, true);
              }
            }
          }, delay);
          translationTimersRef.current.set(cellId, timer);
        };

        const translateCellOnBlur = (rowId, key) => {
          const cellId = `${storageKey}:${rowId}:${key}`;
          if (!dirtyTranslationCellsRef.current.has(cellId)) return;
          const currentRow = (sheetRowsRef.current[storageKey] || []).find(row => row.id === rowId);
          const cell = currentRow?.[key];
          const text = typeof cell === 'object' && cell !== null ? cell[uiLang] || '' : cell || '';
          scheduleCellTranslation(rowId, key, text, 0);
        };

        const updateCell = (rowId, key, val) => {
          const currentRows = sheetRowsRef.current[storageKey] || rows;
          const next = currentRows.map(r => {
            if (r.id !== rowId) return r;
            if (key === 'video' || key === 'book' || key === 'attachment') return { ...r, [key]: val };
            const prevObj = typeof r[key] === 'object' && r[key] !== null ? r[key] : { hi: r[key] || '', ur: r[key] || '', en: r[key] || '' };
            return { ...r, [key]: { ...prevObj, [uiLang]: val } };
          });
          persistRows(next);
          if (key !== 'video' && key !== 'book' && key !== 'attachment' && key !== 'sr' && typeof val === 'string') {
            scheduleCellTranslation(rowId, key, val);
          }
        };

        const handleRowFileUpload = async (rowId, file) => {
          if (!file) return;
          try {
            const parsed = await readUploadedFile(file);
            updateCell(rowId, 'attachment', parsed);
            notify(`फ़ाइल अपलोड हो गई: ${parsed.name}`);
          } catch (err) {
            notify(err.message, true);
          }
        };

        return (
          <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl border border-amber-300/60 shadow-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table
                className="w-full text-left border-collapse text-xs sm:text-sm"
                style={{
                  tableLayout: 'fixed',
                  width: `${cols.reduce((total, column) => total + getColumnWidth(column), isAdmin ? 100 : 0)}px`
                }}
              >
                <colgroup>
                  {cols.map(column => <col key={column.key} style={{ width: `${getColumnWidth(column)}px` }} />)}
                  {isAdmin && <col style={{ width: '100px' }} />}
                </colgroup>
                <thead className="bg-emeraldDeep text-white uppercase text-[11px] tracking-wider">
                  <tr>
                    {cols.map(c => (
                      <th key={c.key} className="relative px-3 py-3 border-r border-emerald-800 whitespace-nowrap">
                        {isAdmin && c.key.startsWith('c_') ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              aria-label={`Column name: ${tVal(c.label)}`}
                              value={tVal(c.label)}
                              onChange={event => {
                                const nextCols = cols.map(column => column.key === c.key
                                  ? { ...column, label: { hi: event.target.value, ur: event.target.value, en: event.target.value } }
                                  : column);
                                setCols(nextCols);
                                setAppValue(columnsStorageKey, JSON.stringify(nextCols));
                              }}
                              className="w-24 rounded px-1.5 py-1 text-emerald-950"
                            />
                            <button
                              type="button"
                              aria-label={`Delete column: ${tVal(c.label)}`}
                              title="Delete column"
                              onClick={() => {
                                if (!window.confirm(`Delete the "${tVal(c.label)}" column and its values?`)) return;
                                const nextCols = cols.filter(column => column.key !== c.key);
                                const currentRows = sheetRowsRef.current[storageKey] || rows;
                                const nextRows = currentRows.map(({ [c.key]: _removed, ...row }) => row);
                                setCols(nextCols);
                                setAppValue(columnsStorageKey, JSON.stringify(nextCols));
                                persistRows(nextRows);
                              }}
                              className="rounded bg-red-600 px-2 py-1 text-white"
                            >
                              ✕
                            </button>
                          </div>
                        ) : tVal(c.label)}
                        {isAdmin && (
                          <div
                            role="separator"
                            aria-label={`Resize ${tVal(c.label)} column`}
                            aria-orientation="vertical"
                            tabIndex={0}
                            onPointerDown={event => {
                              event.preventDefault();
                              event.currentTarget.setPointerCapture(event.pointerId);
                              columnResizeRef.current = {
                                key: c.key,
                                pointerId: event.pointerId,
                                startX: event.clientX,
                                startWidth: getColumnWidth(c)
                              };
                            }}
                            onPointerMove={event => {
                              const resize = columnResizeRef.current;
                              if (!resize || resize.key !== c.key || resize.pointerId !== event.pointerId) return;
                              const width = Math.max(getMinimumColumnWidth(c), Math.min(1000, resize.startWidth + event.clientX - resize.startX));
                              updateColumnWidth(c.key, width);
                            }}
                            onPointerUp={event => {
                              const resize = columnResizeRef.current;
                              if (!resize || resize.key !== c.key || resize.pointerId !== event.pointerId) return;
                              const width = Math.max(getMinimumColumnWidth(c), Math.min(1000, resize.startWidth + event.clientX - resize.startX));
                              updateColumnWidth(c.key, width, true);
                              columnResizeRef.current = null;
                            }}
                            onPointerCancel={event => {
                              const resize = columnResizeRef.current;
                              if (!resize || resize.key !== c.key || resize.pointerId !== event.pointerId) return;
                              const width = Math.max(getMinimumColumnWidth(c), Math.min(1000, resize.startWidth + event.clientX - resize.startX));
                              updateColumnWidth(c.key, width, true);
                              columnResizeRef.current = null;
                            }}
                            onKeyDown={event => {
                              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                              event.preventDefault();
                              const delta = event.key === 'ArrowRight' ? 16 : -16;
                              updateColumnWidth(c.key, Math.max(getMinimumColumnWidth(c), Math.min(1000, getColumnWidth(c) + delta)), true);
                            }}
                            title="Drag to resize column"
                            className="absolute right-0 top-0 z-10 h-full w-2 cursor-col-resize touch-none select-none focus:outline focus:outline-2 focus:outline-amber-300"
                          />
                        )}
                      </th>
                    ))}
                    {isAdmin && <th className="px-3 py-3 text-center whitespace-nowrap">{dict.edit}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-amber-200/50">
                  {visibleRows.map(r => {
                    const isEd = isAdmin && editingId === r.id;
                    return (
                      <tr key={r.id} className={isEd ? 'bg-amber-50 dark:bg-emerald-950' : 'hover:bg-parchment/70 dark:hover:bg-emerald-950/40'}>
                        {cols.map(col => {
                          if (col.key === 'attachment') {
                            const att = r.attachment;
                            const isImg = att && att.mime && att.mime.startsWith('image/');
                            return (
                              <td key={col.key} className="px-3 py-2.5 border-r border-amber-200/50">
                                <div className="flex flex-col gap-1.5">
                                  {att ? (
                                    <div className="flex flex-wrap items-center gap-2">
                                      {isImg && (
                                        <img
                                          src={att.dataUrl}
                                          alt={att.name}
                                          onClick={() => openMedia(richTextToPlainText(tVal(r.topic)), '', tVal(r.desc), att)}
                                          className="w-10 h-10 object-cover rounded-lg border border-amber-400 cursor-pointer shrink-0"
                                        />
                                      )}
                                      <div className="min-w-0 flex-1">
                                        <button
                                          type="button"
                                          onClick={() => openMedia(richTextToPlainText(tVal(r.topic)), '', tVal(r.desc), att)}
                                          className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-emerald-950 text-[11px] font-extrabold shadow inline-flex items-center gap-1"
                                        >
                                          <span>{isImg ? '🖼️' : att.isText ? '📄' : '📕'}</span>
                                          <span>{dict.viewFile}</span>
                                        </button>
                                        <span className="text-[10px] text-slate-500 block truncate mt-0.5 max-w-[145px]" title={att.name}>
                                          {att.name}
                                        </span>
                                      </div>
                                    </div>
                                  ) : (
                                    !isAdmin && <span className="text-slate-400">—</span>
                                  )}

                                  {isAdmin && (
                                    <div className="flex items-center gap-1">
                                      <label className="cursor-pointer px-2.5 py-1 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 shadow">
                                        <span>📎 {att ? 'बदलें' : dict.uploadFile}</span>
                                        <input
                                          type="file"
                                          accept="image/*,.pdf,.txt,.doc,.docx"
                                          onChange={e => handleRowFileUpload(r.id, e.target.files?.[0])}
                                          className="hidden"
                                        />
                                      </label>
                                      {att && (
                                        <button
                                          type="button"
                                          onClick={() => updateCell(r.id, 'attachment', null)}
                                          title="Remove file"
                                          className="px-1.5 py-1 rounded bg-red-100 text-red-700 text-[10px] font-bold"
                                        >
                                          ✕
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </td>
                            );
                          }

                          const v = tVal(r[col.key]);
                          if (isEd) {
                            return (
                              <td key={col.key} className="p-2 border-r border-amber-200/50">
                                <RichTextEditor
                                  value={v}
                                  onChange={value => updateCell(r.id, col.key, value)}
                                  onBlur={() => translateCellOnBlur(r.id, col.key)}
                                  placeholder={col.key === 'video' ? 'https://youtube.com/...' : tVal(col.label)}
                                  toolbarOnFocus
                                />
                              </td>
                            );
                          }
                          if (col.key === 'video') {
                            const videoUrl = richTextToPlainText(v);
                            const ytId = extractYouTubeId(videoUrl);
                            if (!videoUrl) return <td key={col.key} className="px-3 py-2.5 border-r border-amber-200/50 text-slate-400">—</td>;
                            return (
                              <td key={col.key} className="px-3 py-2.5 border-r border-amber-200/50">
                                <div className="rich-text-content break-all">{renderRichText(v)}</div>
                                <button type="button" onClick={() => openMedia(richTextToPlainText(tVal(r.topic)), videoUrl, tVal(r.desc))} className={`mt-1 px-3 py-1.5 rounded-lg ${ytId ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'} text-white text-xs font-bold shadow`}>
                                  ▶ {ytId ? dict.watchHere : dict.openHere}
                                </button>
                              </td>
                            );
                          }
                          if (col.key === 'book') {
                            const bookValue = richTextToPlainText(v);
                            if (!bookValue) return <td key={col.key} className="px-3 py-2.5 border-r border-amber-200/50 text-slate-400">—</td>;
                            const isUrl = /^https?:\/\//i.test(normalizeUrl(bookValue)) && (bookValue.includes('.') || bookValue.includes('/'));
                            return (
                              <td key={col.key} className="px-3 py-2.5 border-r border-amber-200/50">
                                <div className="rich-text-content break-all">{renderRichText(v)}</div>
                                <button type="button" onClick={() => openMedia(isUrl ? richTextToPlainText(tVal(r.topic)) : bookValue, isUrl ? bookValue : '', tVal(r.desc))} className="mt-1 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow">
                                  📖 {isUrl ? dict.openHere : bookValue}
                                </button>
                              </td>
                            );
                          }
                          return (
                            <td key={col.key} className={`rich-text-content px-3 py-2.5 border-r border-amber-200/50 ${col.key === 'topic' ? 'font-bold text-emerald-950 dark:text-amber-200 min-w-[180px]' : ''}`}>
                              {renderRichText(v)}
                            </td>
                          );
                        })}
                        {isAdmin && (
                          <td className="px-3 py-2.5 text-center whitespace-nowrap">
                            {isEd ? (
                              <div className="inline-flex gap-1">
                                <button type="button" onClick={() => { setEditingId(null); notify('Saved!'); }} className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-bold">{dict.save}</button>
                                <button type="button" onClick={() => { persistRows(rows.filter(x => x.id !== r.id)); setEditingId(null); }} className="px-2 py-1 rounded-lg bg-red-600 text-white text-xs font-bold">✕</button>
                              </div>
                            ) : (
                              <button type="button" onClick={() => setEditingId(r.id)} className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-emerald-950 text-xs font-extrabold">
                                ✎ {dict.edit}
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      };

      // ==================== CALENDAR GRID BUILDER ====================
      const renderCalendarGrid = () => {
        const weekdaysMap = {
          hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
          ur: ['اتوار', 'پیر', 'منگل', 'بدھ', 'جمعرات', 'جمعہ', 'ہفتہ'],
          en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
        };
        const pLabels = {
          hi: { f: 'फ़ज्र', d: 'ज़ुहर', a: 'अस्र', m: 'मग़रिब', i: 'ईशा' },
          ur: { f: 'فجر', d: 'ظہر', a: 'عصر', m: 'مغرب', i: 'عشاء' },
          en: { f: 'Fajr', d: 'Dhuhr', a: 'Asr', m: 'Magh', i: 'Isha' }
        }[uiLang];
        const engShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

        let firstDateObj, totalDays;
        if (calMode === 'urdu') {
          firstDateObj = hijriToGregorianDate(calYear, calMonth, 1, hijriOffset);
          totalDays = hijriMonthLengths[calMonth];
        } else if (calMode === 'english') {
          firstDateObj = new Date(calYear, calMonth, 1);
          totalDays = new Date(calYear, calMonth + 1, 0).getDate();
        } else {
          const mappedGregMonth = (calMonth + 2) % 12;
          firstDateObj = new Date(calYear, mappedGregMonth, 15);
          totalDays = 30;
        }

        const firstWeekday = firstDateObj.getDay();
        const coveredGregMonths = new Set();
        const cells = [];

        for (let b = 0; b < firstWeekday; b++) {
          cells.push(<div key={`b-${b}`} className="min-h-[135px] p-2 rounded-xl bg-slate-100/40 dark:bg-emerald-950/20" />);
        }

        for (let d = 1; d <= totalDays; d++) {
          const cellDate = new Date(firstDateObj.getFullYear(), firstDateObj.getMonth(), firstDateObj.getDate() + (d - 1));
          coveredGregMonths.add(cellDate.getMonth());
          const hDate = gregorianToHijriDate(cellDate, hijriOffset);
          const p = calculateAstronomicalPrayers(
            activeLoc.lat, activeLoc.lng, activeLoc.tz,
            cellDate.getFullYear(), cellDate.getMonth(), cellDate.getDate(),
            activeLoc.fajrAngle, activeLoc.ishaAngle, isHanafi
          );
          const isToday = cellDate.getFullYear() === nowTime.getFullYear() && cellDate.getMonth() === nowTime.getMonth() && cellDate.getDate() === nowTime.getDate();

          const subBadge = calMode === 'urdu'
            ? `${cellDate.getDate()} ${engShort[cellDate.getMonth()]}`
            : `${hDate.day} ${MONTHS_GUIDE[hDate.monthIdx].enName.slice(0, 5)}`;

          cells.push(
            <div key={`d-${d}`} className={`min-h-[135px] p-2 rounded-xl border ${isToday ? 'bg-amber-100 border-amber-500 ring-2 ring-amber-400 dark:bg-emerald-900' : 'bg-parchment/85 dark:bg-emerald-950/65 border-amber-300/70'} flex flex-col justify-between shadow-sm`}>
              <div className="flex justify-between items-center border-b border-amber-300/50 pb-1">
                <span className="font-black text-sm text-emerald-950 dark:text-amber-300">{d} {isToday ? '★' : ''}</span>
                <span className="text-[10px] font-bold text-emerald-800 dark:text-amber-200 bg-amber-200/60 dark:bg-emerald-900 px-1.5 py-0.5 rounded">{subBadge}</span>
              </div>
              <div className="my-1 space-y-0.5 text-[9.5px] leading-tight font-mono">
                <div className="flex justify-between text-emerald-900 dark:text-emerald-200"><span>{pLabels.f}:</span><strong>{p.fajr.replace(' AM', '')}</strong></div>
                <div className="flex justify-between text-amber-700 dark:text-amber-400"><span>☀</span><strong>{p.sunrise.replace(' AM', '')}</strong></div>
                <div className="flex justify-between text-slate-700 dark:text-slate-300"><span>{pLabels.d}:</span><strong>{p.dhuhr.replace(' PM', '')}</strong></div>
                <div className="flex justify-between text-slate-700 dark:text-slate-300"><span>{pLabels.a}:</span><strong>{p.asr.replace(' PM', '')}</strong></div>
                <div className="flex justify-between text-amber-800 dark:text-amber-300"><span>{pLabels.m}:</span><strong>{p.maghrib.replace(' PM', '')}</strong></div>
                <div className="flex justify-between text-slate-700 dark:text-slate-300"><span>{pLabels.i}:</span><strong>{p.isha.replace(' PM', '')}</strong></div>
              </div>
            </div>
          );
        }

        const matchingFestivals = festivals.filter(f => {
          if (calMode === 'urdu') return f.type === 'islamic' ? f.hijriMonth === calMonth : coveredGregMonths.has(f.engMonth);
          if (calMode === 'english') return f.engMonth === calMonth;
          return f.engMonth === ((calMonth + 2) % 12);
        });

        return (
          <div className="space-y-6">
            <div className="overflow-x-auto pb-2">
              <div className="min-w-[780px] space-y-1.5">
                <div className="grid grid-cols-7 gap-1.5 text-center text-xs font-extrabold text-emerald-900 dark:text-amber-300 bg-parchment dark:bg-emerald-950/80 py-2 rounded-xl border border-amber-300/60">
                  {weekdaysMap[uiLang].map(w => <div key={w}>{w}</div>)}
                </div>
                <div className="grid grid-cols-7 gap-1.5">{cells}</div>
              </div>
            </div>

            <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border-2 border-amber-400/60 shadow-lg space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-extrabold text-emerald-950 dark:text-white">
                  {calMode === 'urdu' ? `${tVal(MONTHS_GUIDE[calMonth])} ${calYear} AH` : calMode === 'hindi' ? `${tVal(MONTHS_GUIDE[calMonth].hindiCal)} ${calYear}` : `${tVal(MONTHS_GUIDE[calMonth].en)} ${calYear}`} — Festivals & Special Days
                </h3>
                {isAdmin && (
                  <button type="button" onClick={async () => {
                    const newFest = {
                      id: Date.now(), type: calMode === 'urdu' ? 'islamic' : 'national',
                      hijriMonth: calMonth, engMonth: calMonth,
                      dateLabel: { hi: 'विशेष दिन', ur: 'خاص دن', en: 'Special Day' },
                      title: { hi: 'नया पर्व / आयोजन', ur: 'نیا تہوار', en: 'New Festival / Event' },
                      detail: { hi: 'इस विशेष दिन का ऐतिहासिक और धार्मिक महत्व।', ur: 'اس خاص دن کی تاریخی اور مذہبی اہمیت۔', en: 'Historical and religious significance of this day.' }
                    };
                    const next = [newFest, ...festivals];
                    setFestivals(next);
                    setAppValue('ip_festivals', JSON.stringify(next));
                    try {
                      await flushAppState();
                      notify('Festival added to this month!');
                    } catch {
                      // Persistence errors are shown by the shared persistence handler.
                    }
                  }} className="px-3.5 py-1.5 rounded-xl bg-emeraldDeep text-white text-xs font-bold">+ Add Festival</button>
                )}
              </div>
              {matchingFestivals.length === 0 ? (
                <p className="text-xs text-slate-500 p-4 rounded-xl bg-parchment/70 dark:bg-emerald-950/50 text-center">No scheduled festivals recorded in this month.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {matchingFestivals.map(f => (
                    <div key={f.id} className="p-4 rounded-2xl bg-parchment dark:bg-emerald-950/60 border border-amber-300/70 space-y-1.5">
                      <span className={`text-xs font-extrabold ${f.type === 'islamic' ? 'bg-emeraldDeep text-amber-300' : 'bg-amber-600 text-white'} px-2.5 py-0.5 rounded-full inline-block`}>
                        {tVal(f.dateLabel)}
                      </span>
                      <h4 className="font-extrabold text-base text-emerald-950 dark:text-white">{tVal(f.title)}</h4>
                      <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">{tVal(f.detail)}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      };

      // ==================== JANTRI MONTH TABLE BUILDER ====================
      const renderJantriMonthBox = (mIdx) => {
        const mInfo = MONTHS_GUIDE[mIdx];
        const daysInM = new Date(jantriYear, mIdx + 1, 0).getDate();
        const daysShort = {
          hi: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'],
          ur: ['اتوار', 'پیر', 'منگل', 'بدھ', 'جمعرات', 'جمعہ', 'ہفتہ'],
          en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
        }[uiLang];

        return (
          <div key={mIdx} className="bg-ivoryCard dark:bg-nightCard rounded-2xl border border-amber-300/60 shadow-xl overflow-hidden">
            <div className="bg-emerald-900 text-amber-300 px-4 py-2.5 font-extrabold text-sm flex justify-between">
              <span>{tVal(mInfo.en)} {jantriYear} ({tVal(activeLoc.name)})</span>
              <span>{daysInM} Days</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-center border-collapse text-xs">
                <thead className="bg-emeraldDeep text-white uppercase text-[11px]">
                  <tr>
                    <th className="p-2.5 border-r border-emerald-800">Date & Day</th>
                    <th className="p-2.5 border-r border-emerald-800">Hijri Date</th>
                    <th className="p-2.5 border-r border-emerald-800 text-amber-300">{dict.sehri}</th>
                    <th className="p-2.5 border-r border-emerald-800">{dict.fajr}</th>
                    <th className="p-2.5 border-r border-emerald-800 text-amber-300">{dict.sunrise}</th>
                    <th className="p-2.5 border-r border-emerald-800">{dict.dhuhr}</th>
                    <th className="p-2.5 border-r border-emerald-800">{dict.asr}</th>
                    <th className="p-2.5 border-r border-emerald-800 text-amber-300">{dict.maghrib}</th>
                    <th className="p-2.5">{dict.isha}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-amber-200/50">
                  {Array.from({ length: daysInM }, (_, i) => i + 1).map(d => {
                    const dtObj = new Date(jantriYear, mIdx, d);
                    const hDate = gregorianToHijriDate(dtObj, hijriOffset);
                    const p = calculateAstronomicalPrayers(
                      activeLoc.lat, activeLoc.lng, activeLoc.tz,
                      jantriYear, mIdx, d, activeLoc.fajrAngle, activeLoc.ishaAngle, isHanafi
                    );
                    const isToday = jantriYear === nowTime.getFullYear() && mIdx === nowTime.getMonth() && d === nowTime.getDate();
                    return (
                      <tr key={d} className={isToday ? 'bg-amber-100/90 dark:bg-emerald-900/80 font-extrabold' : 'hover:bg-parchment/70 dark:hover:bg-emerald-950/40'}>
                        <td className="p-2 border-r border-amber-200/50">{d} {tVal(mInfo.en).split(' ')[0]} ({daysShort[dtObj.getDay()]}) {isToday ? '★' : ''}</td>
                        <td className="p-2 border-r border-amber-200/50">{hDate.day} {MONTHS_GUIDE[hDate.monthIdx].enName} {hDate.year}</td>
                        <td className="p-2 border-r border-amber-200/50 text-emerald-800 dark:text-amber-300 font-bold">{p.sehri}</td>
                        <td className="p-2 border-r border-amber-200/50">{p.fajr}</td>
                        <td className="p-2 border-r border-amber-200/50 text-amber-800 dark:text-amber-200 font-semibold">{p.sunrise}</td>
                        <td className="p-2 border-r border-amber-200/50">{p.dhuhr}</td>
                        <td className="p-2 border-r border-amber-200/50">{p.asr}</td>
                        <td className="p-2 border-r border-amber-200/50 text-amber-800 dark:text-amber-300 font-bold">{p.maghrib}</td>
                        <td className="p-2">{p.isha}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      };

      const navTabs = [
        { id: 'home', label: dict.navHome, icon: '🕌' },
        { id: 'jantri', label: dict.navJantri, icon: '⏰' },
        { id: 'calendar', label: dict.navCalendar, icon: '📅' },
        { id: 'tree', label: dict.navTree, icon: '🌳' },
        { id: 'excel', label: dict.navExcel, icon: '📊' },
        { id: 'imp', label: dict.navImp, icon: '⭐' },
        { id: 'library', label: dict.navLibrary, icon: '📚' },
        { id: 'wordpad', label: dict.navWord, icon: '✍️' },
        { id: 'qibla', label: dict.navQibla, icon: '🧭' },
        { id: 'contact', label: dict.navContact, icon: '📞' },
        ...(isAdmin ? [{ id: 'secret', label: dict.navSecret, icon: '💬' }] : [])
      ];

      const filteredLibrary = libraryItems.filter(b => {
        if (!libSearch.trim()) return true;
        const q = libSearch.toLowerCase();
        return `${tVal(b.title)} ${b.author} ${tVal(b.desc)} ${b.uploadedFile?.name || ''}`.toLowerCase().includes(q);
      });

      return (
        <div className="min-h-screen flex flex-col">
          {/* TOAST */}
          {toast && (
            <div className="fixed bottom-24 lg:bottom-5 right-4 z-50 max-w-sm no-print">
              <div className={`bg-emeraldDeep text-white border-l-4 ${toast.isErr ? 'border-red-400' : 'border-amber-400'} px-4 py-3 rounded-2xl shadow-2xl text-xs sm:text-sm font-bold`}>
                {toast.msg}
              </div>
            </div>
          )}

          {/* ADMIN BANNER (ONLY WHEN UNLOCKED) */}
          {isAdmin && (
            <div className="bg-gradient-to-r from-amber-500 via-yellow-400 to-amber-500 text-emerald-950 px-4 py-2 shadow-lg sticky top-0 z-40 border-b border-amber-700 no-print">
              <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-extrabold">
                <span>🔓 {dict.adminActive} — Gemini AI, File Upload & Manual Studio Unlocked</span>
                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-xl bg-emerald-950 text-white p-0.5 text-[11px]">
                    <button type="button" onClick={() => { setContentMode('auto'); setAppValue('ip_content_mode', 'auto'); notify('Mode: Gemini AI Auto'); }} className={`px-2.5 py-1 rounded-lg ${contentMode === 'auto' ? 'bg-amber-400 text-emerald-950 font-black' : ''}`}>🤖 Auto AI</button>
                    <button type="button" onClick={() => { setContentMode('manual'); setAppValue('ip_content_mode', 'manual'); notify('Mode: Manual Editable'); }} className={`px-2.5 py-1 rounded-lg ${contentMode === 'manual' ? 'bg-amber-400 text-emerald-950 font-black' : ''}`}>✍️ Manual</button>
                  </div>
                  <button type="button" onClick={handleAdminLogout} className="bg-red-700 hover:bg-red-800 text-white px-3.5 py-1 rounded-xl text-xs shadow">
                    🔒 Lock
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 1. TOP APP BAR: DATES, MOON OFFSET, LANGUAGE & INSTALL APP */}
          <div className="bg-emeraldDeep text-emerald-50 border-b border-amber-500/30 text-xs sm:text-sm no-print">
            <div className="max-w-7xl mx-auto px-4 py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="bg-amber-400/20 border border-amber-400/40 text-amber-300 px-2.5 py-0.5 rounded-full font-bold">📅 {topDates.day}</span>
                <div className="bg-emerald-950/80 border border-emerald-700 px-2.5 py-0.5 rounded-full text-amber-200 font-semibold flex items-center gap-1.5">
                  <span>🌙 {topDates.hijri}</span>
                  <span className="inline-flex items-center gap-0.5 border-l border-emerald-700 pl-1.5 text-[10px]">
                    {[-1, 0, 1].map(off => (
                      <button key={off} type="button" onClick={() => { setHijriOffset(off); setAppValue('ip_hijri_offset', String(off)); }} className={`px-1 rounded font-bold ${hijriOffset === off ? 'bg-amber-400 text-emerald-950' : 'bg-emerald-900 hover:bg-amber-400 hover:text-emerald-950'}`}>
                        {off > 0 ? `+${off}` : off}
                      </button>
                    ))}
                  </span>
                </div>
                <span className="bg-emerald-950/80 border border-emerald-700 px-2.5 py-0.5 rounded-full text-emerald-100">🗓 {topDates.english}</span>
                <span className="hidden md:inline-block bg-emerald-950/80 border border-emerald-700 px-2.5 py-0.5 rounded-full text-emerald-100">🌿 {topDates.hindi}</span>
              </div>

              <div className="flex items-center gap-2 ml-auto">
                <button type="button" onClick={triggerInstallApp} className="px-3 h-8 rounded-full bg-emerald-500 hover:bg-emerald-400 text-emerald-950 font-extrabold text-xs shadow flex items-center gap-1">
                  📲 <span>{dict.installApp}</span>
                </button>
                <div className="flex items-center bg-emerald-950 border border-amber-500/50 rounded-full p-0.5 text-[11px] font-bold">
                  {[{ id: 'hi', lbl: 'हिंदी' }, { id: 'ur', lbl: 'اردو' }, { id: 'en', lbl: 'English' }].map(l => (
                    <button key={l.id} type="button" onClick={() => { setUiLang(l.id); setAppValue('ip_ui_lang', l.id); }} className={`px-2.5 py-1 rounded-full transition ${uiLang === l.id ? 'bg-amber-400 text-emerald-950 font-extrabold' : 'text-emerald-100 hover:text-amber-300'}`}>
                      {l.lbl}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={() => setDarkMode(!darkMode)} className="w-8 h-8 rounded-full bg-emerald-900 hover:bg-emerald-800 border border-amber-500/40 flex items-center justify-center text-amber-300">
                  {darkMode ? '☀️' : '🌙'}
                </button>
                {isAdmin ? (
                  <button type="button" onClick={handleAdminLogout} className="px-3 h-8 rounded-full bg-emerald-400 text-emerald-950 font-extrabold text-xs shadow">
                    🔓 {dict.adminActive}
                  </button>
                ) : (
                  <button type="button" onClick={() => setShowUnlockModal(true)} className="px-3 h-8 rounded-full bg-amber-400 hover:bg-amber-300 text-emerald-950 font-extrabold text-xs shadow">
                    🔒 {dict.adminLogin}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 2. PERMANENT APP HEADER & GPS / NEXT PRAYER DASHBOARD */}
          <header className="hero-islamic-bg text-white shadow-2xl border-b-4 border-goldAntique">
            <div className="max-w-7xl mx-auto px-4 py-4 sm:py-5 space-y-4">
              <div className="w-full bg-emerald-950/75 border-2 border-amber-400/60 rounded-3xl px-4 sm:px-5 py-4 shadow-xl flex flex-col lg:flex-row items-center justify-between gap-4">
                <div className="flex-1 text-center lg:text-left">
                  <h1 className="text-2xl sm:text-4xl font-black tracking-wide text-amber-200 drop-shadow">
                    ISLAMIC PORTAL
                  </h1>
                  <p className="text-xs sm:text-sm text-emerald-100/90 mt-1">{dict.subtitle}</p>
                </div>

                {/* LIVE GPS & NEXT PRAYER COUNTDOWN */}
                <div className="bg-emerald-900/90 border border-amber-400/50 rounded-2xl p-3 flex flex-wrap items-center justify-center gap-3 shadow-lg w-full lg:w-auto no-print">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-amber-300 font-bold">{dict.selectCity}</span>
                      <span className="text-[10px] font-mono bg-emerald-950/90 text-emerald-300 px-2 py-0.5 rounded-full border border-emerald-700">
                        {activeLoc.lat.toFixed(2)}°, {activeLoc.lng.toFixed(2)}°
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      <select value={cityKey} onChange={e => setCityKey(e.target.value)} className="bg-emerald-950 text-white text-xs font-bold px-2.5 py-1.5 rounded-xl border border-emerald-600 max-w-[175px]">
                        {gpsLocation && <option value="gps">📍 {gpsLocation.label}</option>}
                        {Object.keys(PRESET_CITIES).map(k => (
                          <option key={k} value={k}>{tVal(PRESET_CITIES[k].name)}</option>
                        ))}
                      </select>
                      <select value={isHanafi ? 'hanafi' : 'shafii'} onChange={e => setIsHanafi(e.target.value === 'hanafi')} className="bg-emerald-950 text-amber-300 text-xs font-bold px-2.5 py-1.5 rounded-xl border border-amber-500/50">
                        <option value="hanafi">हनफ़ी / Hanafi</option>
                        <option value="shafii">शाफ़ई / Shafi'i</option>
                      </select>
                      <button type="button" onClick={() => detectLiveGPS(false)} className="bg-amber-400 hover:bg-amber-300 text-emerald-950 text-xs font-extrabold px-2.5 py-1.5 rounded-xl shadow">
                        {gpsLoading ? '📡 ...' : '📍 Live GPS'}
                      </button>
                    </div>
                    <span className="text-[10px] text-emerald-200/90 block mt-1">{gpsStatus}</span>
                  </div>

                  <div className="h-11 w-px bg-emerald-700 hidden sm:block" />

                  <div className="text-center sm:text-left">
                    <div className="flex items-center justify-center sm:justify-start gap-2">
                      <span className="text-[11px] text-amber-300 font-extrabold">
                        {uiLang === 'ur' ? `اگلی نماز: ${nextPrayerInfo.name}` : uiLang === 'en' ? `Next Prayer: ${nextPrayerInfo.name}` : `अगली नमाज़: ${nextPrayerInfo.name}`}
                      </span>
                      <span className="text-[11px] font-mono font-bold bg-amber-400 text-emerald-950 px-2 py-0.5 rounded-md">
                        {nextPrayerInfo.time12}
                      </span>
                      <span className="text-[11px] font-mono bg-emerald-950 px-2 py-0.5 rounded text-emerald-200">
                        {nowTime.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </span>
                    </div>
                    <span className="text-xl sm:text-2xl font-extrabold font-mono text-white tracking-wide block mt-0.5">
                      {countdownStr}
                    </span>
                  </div>
                </div>
              </div>

              {/* 8 PRAYER & SUNRISE/SUNSET CARDS */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
                {[
                  { key: 'sehri', lbl: dict.sehri, val: todayPrayers.sehri, amber: true },
                  { key: 'fajr', lbl: dict.fajr, val: todayPrayers.fajr, highlight: nextPrayerInfo.key === 'fajr' },
                  { key: 'sunrise', lbl: dict.sunrise, val: todayPrayers.sunrise, amber: true },
                  { key: 'dhuhr', lbl: dict.dhuhr, val: todayPrayers.dhuhr, highlight: nextPrayerInfo.key === 'dhuhr' },
                  { key: 'asr', lbl: dict.asr, val: todayPrayers.asr, highlight: nextPrayerInfo.key === 'asr' },
                  { key: 'sunset', lbl: dict.sunset, val: todayPrayers.sunset, amber: true },
                  { key: 'maghrib', lbl: dict.maghrib, val: todayPrayers.maghrib, highlight: nextPrayerInfo.key === 'maghrib' },
                  { key: 'isha', lbl: dict.isha, val: todayPrayers.isha, highlight: nextPrayerInfo.key === 'isha' }
                ].map(box => (
                  <div key={box.key} className={`${box.amber ? 'bg-amber-500/20 border-amber-400/60' : 'bg-emerald-950/75 border-emerald-700'} ${box.highlight ? 'ring-2 ring-amber-400 bg-emerald-900/95' : ''} border rounded-2xl p-2 text-center`}>
                    <span className={`text-[11px] ${box.amber ? 'text-amber-300 font-bold' : 'text-emerald-200 font-semibold'} block`}>{box.lbl}</span>
                    <span className={`text-sm sm:text-base font-extrabold ${box.amber ? 'text-amber-200' : 'text-white'} block mt-0.5`}>{box.val}</span>
                  </div>
                ))}
              </div>
            </div>
          </header>

          {/* 3. TOP NAVIGATION BAR */}
          <nav className="max-w-7xl mx-auto w-full px-4 -mt-4 relative z-20 no-print">
            <div className="bg-ivoryCard dark:bg-nightCard p-2 rounded-2xl shadow-xl border border-amber-400/50 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {navTabs.map(t => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-bold whitespace-nowrap transition flex items-center gap-1.5 ${activeTab === t.id ? 'bg-emeraldDeep text-white border-amber-400 shadow-md' : 'border-transparent text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-900/50'}`}
                >
                  <span>{t.icon}</span>
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          </nav>

          {/* 4. MAIN APP WORKSPACE */}
          <main className="max-w-7xl mx-auto w-full px-4 py-6 flex-1">
            {/* ==================== TAB 1: HOME ==================== */}
            {activeTab === 'home' && (
              <div className="space-y-6">
                {isAdmin && (
                  <div className="bg-gradient-to-r from-emeraldDeep to-emerald-900 text-white rounded-2xl border-2 border-amber-400 p-4 shadow-xl space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-extrabold text-amber-300 uppercase">⚙️ Admin AI Providers & Daily Automation Settings</span>
                        <p className="text-xs text-emerald-100">
                          {aiProviders.gemini && aiProviders.groq
                            ? 'Gemini and Groq are configured. Choose Auto for fallback or select a specific provider.'
                            : aiProviders.gemini
                              ? 'Gemini is configured. Add GROQ_API_KEY to enable Groq and automatic fallback.'
                              : aiProviders.groq
                                ? 'Groq is configured. Add GEMINI_API_KEY to enable Gemini.'
                                : 'Set GEMINI_API_KEY and/or GROQ_API_KEY in the server .env file to enable AI.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor="ai-provider-select" className="text-xs font-bold">Generate with:</label>
                        <select
                          id="ai-provider-select"
                          aria-label="AI provider for generation"
                          value={aiProviderPreference}
                          onChange={(event) => {
                            setAiProviderPreference(event.target.value);
                            setAppValue('ip_ai_provider', event.target.value);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-950 border border-emerald-700 text-xs font-bold text-white"
                        >
                          <option value="auto" disabled={!aiConfigured}>Auto (fallback)</option>
                          <option value="gemini" disabled={!aiProviders.gemini}>Gemini</option>
                          <option value="groq" disabled={!aiProviders.groq}>Groq</option>
                        </select>
                        <span className="text-xs font-bold">Content Mode:</span>
                        <button type="button" onClick={() => { setContentMode('auto'); setAppValue('ip_content_mode', 'auto'); notify('Auto AI Mode Enabled'); }} className={`px-3 py-1.5 rounded-xl text-xs font-extrabold ${contentMode === 'auto' ? 'bg-amber-400 text-emerald-950' : 'bg-emerald-950 text-white border border-emerald-700'}`}>🤖 Auto (AI fallback)</button>
                        <button type="button" onClick={() => { setContentMode('manual'); setAppValue('ip_content_mode', 'manual'); notify('Manual Editable Mode Enabled'); }} className={`px-3 py-1.5 rounded-xl text-xs font-extrabold ${contentMode === 'manual' ? 'bg-amber-400 text-emerald-950' : 'bg-emerald-950 text-white border border-emerald-700'}`}>✍️ Manual Editable</button>
                      </div>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <button type="button" onClick={() => { generateAyatWithAI(); generateHadithWithAI(); }} className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-emerald-950 text-xs font-extrabold shadow">
                        🔄 Refresh Today's Ayat & Hadith via AI
                      </button>
                    </div>
                  </div>
                )}

                {/* Global Search */}
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl shadow-lg border border-amber-400/50 p-4">
                  <input
                    type="text"
                    value={globalSearch}
                    onChange={e => setGlobalSearch(e.target.value)}
                    placeholder={hint('globalSearch')}
                    className="w-full px-4 py-3 rounded-xl bg-parchment dark:bg-emerald-950/70 border border-amber-300/60 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                  {globalSearch.trim() && (
                    <div className="mt-3 pt-3 border-t border-amber-200/60 grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      {[...excelRows, ...impRows].filter(r => `${tVal(r.topic)} ${tVal(r.desc)}`.toLowerCase().includes(globalSearch.toLowerCase())).map(r => (
                        <div key={r.id} onClick={() => setActiveTab(r.id >= 100 ? 'imp' : 'excel')} className="cursor-pointer p-3 rounded-xl bg-parchment dark:bg-emerald-950/70 border border-amber-300/60 hover:border-emerald-600">
                          <span className="text-[10px] font-bold bg-amber-200 text-emerald-950 px-2 py-0.5 rounded">{r.id >= 100 ? dict.navImp : dict.navExcel}</span>
                          <h4 className="text-xs sm:text-sm font-bold mt-1">{tVal(r.topic)}</h4>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* TODAY'S TOPIC */}
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl border-2 border-amber-400/70 p-5 shadow-md space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">✨ {dict.todayTopicLabel}</span>
                        <span className="text-[11px] font-bold bg-emerald-100 dark:bg-emerald-900 text-emerald-900 dark:text-amber-300 px-2.5 py-0.5 rounded-full">
                          {tVal(activeTopic.category)}
                        </span>
                      </div>
                      <h2 className="text-lg sm:text-2xl font-extrabold text-emerald-950 dark:text-white mt-1">{tVal(activeTopic.topic)}</h2>
                    </div>
                    <div className="flex items-center gap-2">
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={topicsPool.length <= 1}
                          onClick={deleteActiveTopic}
                          title={topicsPool.length <= 1 ? 'At least one topic must remain' : 'Delete the selected topic'}
                          className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-extrabold"
                        >
                          🗑 Delete Topic
                        </button>
                      )}
                      <span className="text-[11px] font-bold bg-emeraldDeep text-amber-300 px-3 py-1 rounded-full">{topDates.english}</span>
                    </div>
                  </div>

                  {isAdmin && (
                    <div className="bg-emerald-50/95 dark:bg-emerald-950/90 border-2 border-amber-500 rounded-2xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/50 pb-2">
                        <span className="text-xs sm:text-sm font-extrabold text-emerald-950 dark:text-amber-300">🛠️ Admin Topic Studio (AI & Manual Editor)</span>
                        <div className="flex flex-wrap gap-1.5">
                          {topicsPool.map((tp, idx) => (
                            <button key={idx} type="button" onClick={() => {
                              setActiveTopicIdx(idx);
                              setAppValue('ip_active_topic_idx', String(idx));
                              setStudioForm({
                                catHi: tp.category.hi || '', catUr: tp.category.ur || '', catEn: tp.category.en || '',
                                titleHi: tp.topic.hi || '', titleUr: tp.topic.ur || '', titleEn: tp.topic.en || '',
                                detailHi: tp.detail.hi || '', detailUr: tp.detail.ur || '', detailEn: tp.detail.en || '',
                                takeawayHi: tp.takeaway?.hi || '', takeawayUr: tp.takeaway?.ur || '', takeawayEn: tp.takeaway?.en || ''
                              });
                            }} className={`px-2.5 py-1 rounded-full text-xs font-bold ${idx === activeTopicIdx ? 'bg-emeraldDeep text-white' : 'bg-white text-slate-700 border border-amber-300'}`}>
                              #{idx + 1} {tVal(tp.topic).slice(0, 16)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <input type="text" value={studioQuery} onChange={e => setStudioQuery(e.target.value)} placeholder={hint('topicPrompt')} className="flex-1 px-3.5 py-2 rounded-xl bg-white dark:bg-nightCard border border-amber-400 text-xs sm:text-sm" />
                        <button type="button" disabled={aiLoadingField === 'topic'} onClick={generateTopicWithAI} className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-emerald-950 text-xs font-extrabold shadow">
                          {aiLoadingField === 'topic' ? '⏳ Generating...' : '✨ Generate with selected AI'}
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                        <div className="space-y-1.5 bg-white/80 dark:bg-nightCard p-2.5 rounded-xl border border-amber-300">
                          <span className="font-extrabold text-emerald-800 dark:text-amber-300 block">हिंदी (Hindi)</span>
                          <input type="text" value={studioForm.catHi} onChange={e => setStudioForm({ ...studioForm, catHi: e.target.value })} placeholder={hint('categoryHi')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                          <input type="text" value={studioForm.titleHi} onChange={e => setStudioForm({ ...studioForm, titleHi: e.target.value })} placeholder={hint('titleHi')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 font-bold dark:bg-emerald-950" />
                          <textarea rows="3" value={studioForm.detailHi} onChange={e => setStudioForm({ ...studioForm, detailHi: e.target.value })} placeholder={hint('detailHi')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                          <input type="text" value={studioForm.takeawayHi} onChange={e => setStudioForm({ ...studioForm, takeawayHi: e.target.value })} placeholder={hint('takeawayHi')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                        </div>

                        <div className="space-y-1.5 bg-white/80 dark:bg-nightCard p-2.5 rounded-xl border border-amber-300" dir="rtl">
                          <span className="font-extrabold text-emerald-800 dark:text-amber-300 block">اردو (Urdu)</span>
                          <input type="text" value={studioForm.catUr} onChange={e => setStudioForm({ ...studioForm, catUr: e.target.value })} placeholder={hint('categoryUr')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                          <input type="text" value={studioForm.titleUr} onChange={e => setStudioForm({ ...studioForm, titleUr: e.target.value })} placeholder={hint('titleUr')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 font-bold dark:bg-emerald-950" />
                          <textarea rows="3" value={studioForm.detailUr} onChange={e => setStudioForm({ ...studioForm, detailUr: e.target.value })} placeholder={hint('detailUr')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                          <input type="text" value={studioForm.takeawayUr} onChange={e => setStudioForm({ ...studioForm, takeawayUr: e.target.value })} placeholder={hint('takeawayUr')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                        </div>

                        <div className="space-y-1.5 bg-white/80 dark:bg-nightCard p-2.5 rounded-xl border border-amber-300">
                          <span className="font-extrabold text-emerald-800 dark:text-amber-300 block">English</span>
                          <input type="text" value={studioForm.catEn} onChange={e => setStudioForm({ ...studioForm, catEn: e.target.value })} placeholder={hint('categoryEn')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                          <input type="text" value={studioForm.titleEn} onChange={e => setStudioForm({ ...studioForm, titleEn: e.target.value })} placeholder={hint('titleEn')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 font-bold dark:bg-emerald-950" />
                          <textarea rows="3" value={studioForm.detailEn} onChange={e => setStudioForm({ ...studioForm, detailEn: e.target.value })} placeholder={hint('detailEn')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                          <input type="text" value={studioForm.takeawayEn} onChange={e => setStudioForm({ ...studioForm, takeawayEn: e.target.value })} placeholder={hint('takeawayEn')} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 dark:bg-emerald-950" />
                        </div>
                      </div>

                      <div className="flex justify-end">
                        <button type="button" onClick={saveManualTopicFromStudio} className="px-5 py-2 rounded-xl bg-emeraldDeep text-white text-xs font-extrabold shadow">
                          ✅ Save & Publish Today's Topic
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="bg-parchment dark:bg-emerald-950/60 p-4 rounded-xl border border-amber-300/60 space-y-2.5">
                    <span className="text-[11px] font-extrabold text-emerald-800 dark:text-amber-300 uppercase">{dict.topicDetailHeading}</span>
                    <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line">{tVal(activeTopic.detail)}</p>
                    {tVal(activeTopic.takeaway) && (
                      <div className="pt-2 border-t border-amber-300/60 text-xs font-bold text-emerald-900 dark:text-amber-200">
                        💡 {tVal(activeTopic.takeaway)}
                      </div>
                    )}
                  </div>
                </div>

                {/* TODAY'S QURAN AYAT & HADITH */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <article className="bg-ivoryCard dark:bg-nightCard rounded-2xl shadow-xl border border-amber-300/60 overflow-hidden">
                    <div className="bg-gradient-to-r from-emeraldDeep to-emeraldRoyal text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-bold text-base">📖 {dict.dailyAyat}</h3>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs bg-emerald-950/70 border border-amber-400/40 px-2.5 py-1 rounded-full text-amber-300">{tVal(dailyAyat.ref)}</span>
                        {isAdmin && (
                          <button type="button" onClick={() => setEditingAyat(!editingAyat)} className="px-2.5 py-1 rounded-lg bg-amber-400 text-emerald-950 text-xs font-extrabold">
                            {editingAyat ? '✕' : '✎ AI / Edit'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isAdmin && editingAyat && (
                      <div className="p-4 bg-emerald-50 dark:bg-emerald-950 border-b border-amber-400 space-y-2.5 text-xs">
                        <div className="flex gap-2">
                          <input type="text" value={ayatTopicPrompt} onChange={e => setAyatTopicPrompt(e.target.value)} placeholder={hint('ayatTopic')} className="flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-400" />
                          <button type="button" disabled={aiLoadingField === 'ayat'} onClick={generateAyatWithAI} className="px-3 py-1.5 rounded-lg bg-amber-400 text-emerald-950 font-extrabold">
                            {aiLoadingField === 'ayat' ? '⏳...' : '✨ Generate Ayat'}
                          </button>
                        </div>
                        <textarea rows="2" dir="rtl" value={dailyAyat.arabic} onChange={e => setDailyAyat({ ...dailyAyat, arabic: e.target.value })} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300 font-arabic text-lg" />
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input type="text" value={dailyAyat.ref.hi} onChange={e => setDailyAyat({ ...dailyAyat, ref: { ...dailyAyat.ref, hi: e.target.value } })} placeholder={hint('ayatRefHi')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                          <input type="text" dir="rtl" value={dailyAyat.ref.ur} onChange={e => setDailyAyat({ ...dailyAyat, ref: { ...dailyAyat.ref, ur: e.target.value } })} placeholder={hint('ayatRefUr')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                          <input type="text" value={dailyAyat.ref.en} onChange={e => setDailyAyat({ ...dailyAyat, ref: { ...dailyAyat.ref, en: e.target.value } })} placeholder={hint('ayatRefEn')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        </div>
                        <textarea rows="2" value={dailyAyat.trans.hi} onChange={e => setDailyAyat({ ...dailyAyat, trans: { ...dailyAyat.trans, hi: e.target.value } })} placeholder={hint('translationHi')} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        <textarea rows="2" dir="rtl" value={dailyAyat.trans.ur} onChange={e => setDailyAyat({ ...dailyAyat, trans: { ...dailyAyat.trans, ur: e.target.value } })} placeholder={hint('translationUr')} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        <textarea rows="2" value={dailyAyat.trans.en} onChange={e => setDailyAyat({ ...dailyAyat, trans: { ...dailyAyat.trans, en: e.target.value } })} placeholder={hint('translationEn')} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        <button type="button" onClick={async () => { setAppValue('ip_daily_ayat', JSON.stringify(dailyAyat)); try { await flushAppState(); setEditingAyat(false); notify('Today\'s Ayat saved!'); } catch {} }} className="w-full py-2 rounded-xl bg-emeraldDeep text-white font-extrabold">
                          ✅ Save Ayat
                        </button>
                      </div>
                    )}

                    <div className="p-5 space-y-4">
                      <p className="font-arabic text-2xl sm:text-3xl text-right text-emerald-950 dark:text-amber-200 bg-parchment dark:bg-emerald-950/70 p-4 rounded-2xl border border-amber-300/50" dir="rtl">
                        {dailyAyat.arabic}
                      </p>
                      <p className="text-sm sm:text-base text-slate-800 dark:text-slate-200 leading-relaxed">{tVal(dailyAyat.trans)}</p>
                    </div>
                  </article>

                  <article className="bg-ivoryCard dark:bg-nightCard rounded-2xl shadow-xl border border-amber-300/60 overflow-hidden">
                    <div className="bg-gradient-to-r from-amber-700 via-amber-600 to-amber-700 text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-bold text-base">📜 {dict.dailyHadith}</h3>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs bg-amber-950/60 border border-amber-200/40 px-2.5 py-1 rounded-full text-amber-100">{tVal(dailyHadith.ref)}</span>
                        {isAdmin && (
                          <button type="button" onClick={() => setEditingHadith(!editingHadith)} className="px-2.5 py-1 rounded-lg bg-emeraldDeep text-amber-300 text-xs font-extrabold">
                            {editingHadith ? '✕' : '✎ AI / Edit'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isAdmin && editingHadith && (
                      <div className="p-4 bg-amber-50 dark:bg-emerald-950 border-b border-amber-400 space-y-2.5 text-xs">
                        <div className="flex gap-2">
                          <input type="text" value={hadithTopicPrompt} onChange={e => setHadithTopicPrompt(e.target.value)} placeholder={hint('hadithTopic')} className="flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-400" />
                          <button type="button" disabled={aiLoadingField === 'hadith'} onClick={generateHadithWithAI} className="px-3 py-1.5 rounded-lg bg-emeraldDeep text-amber-300 font-extrabold">
                            {aiLoadingField === 'hadith' ? '⏳...' : '✨ Generate Hadith'}
                          </button>
                        </div>
                        <textarea rows="2" dir="rtl" value={dailyHadith.arabic} onChange={e => setDailyHadith({ ...dailyHadith, arabic: e.target.value })} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300 font-arabic text-lg" />
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input type="text" value={dailyHadith.ref.hi} onChange={e => setDailyHadith({ ...dailyHadith, ref: { ...dailyHadith.ref, hi: e.target.value } })} placeholder={hint('hadithRefHi')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                          <input type="text" dir="rtl" value={dailyHadith.ref.ur} onChange={e => setDailyHadith({ ...dailyHadith, ref: { ...dailyHadith.ref, ur: e.target.value } })} placeholder={hint('hadithRefUr')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                          <input type="text" value={dailyHadith.ref.en} onChange={e => setDailyHadith({ ...dailyHadith, ref: { ...dailyHadith.ref, en: e.target.value } })} placeholder={hint('hadithRefEn')} className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        </div>
                        <textarea rows="2" value={dailyHadith.trans.hi} onChange={e => setDailyHadith({ ...dailyHadith, trans: { ...dailyHadith.trans, hi: e.target.value } })} placeholder={hint('translationHi')} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        <textarea rows="2" dir="rtl" value={dailyHadith.trans.ur} onChange={e => setDailyHadith({ ...dailyHadith, trans: { ...dailyHadith.trans, ur: e.target.value } })} placeholder={hint('translationUr')} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        <textarea rows="2" value={dailyHadith.trans.en} onChange={e => setDailyHadith({ ...dailyHadith, trans: { ...dailyHadith.trans, en: e.target.value } })} placeholder={hint('translationEn')} className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-nightCard border border-amber-300" />
                        <button type="button" onClick={async () => { setAppValue('ip_daily_hadith', JSON.stringify(dailyHadith)); try { await flushAppState(); setEditingHadith(false); notify('Today\'s Hadith saved!'); } catch {} }} className="w-full py-2 rounded-xl bg-amber-600 text-white font-extrabold">
                          ✅ Save Hadith
                        </button>
                      </div>
                    )}

                    <div className="p-5 space-y-4">
                      <p className="font-arabic text-xl sm:text-2xl text-right text-emerald-950 dark:text-amber-200 bg-parchment dark:bg-emerald-950/70 p-4 rounded-2xl border border-amber-300/50" dir="rtl">
                        {dailyHadith.arabic}
                      </p>
                      <p className="text-sm sm:text-base text-slate-800 dark:text-slate-200 leading-relaxed">{tVal(dailyHadith.trans)}</p>
                    </div>
                  </article>
                </div>

                {/* QUICK APP TILES */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                  {[
                    { tab: 'jantri', icon: '⏰', title: dict.navJantri, desc: 'Unlimited years & 12-month prayer schedule' },
                    { tab: 'calendar', icon: '📅', title: dict.navCalendar, desc: 'All 5 prayers in every date box + festivals' },
                    { tab: 'tree', icon: '🌳', title: dict.navTree, desc: '88 generations from Hazrat Adam (AS) to Prophet ﷺ' },
                    { tab: 'excel', icon: '📊', title: dict.navExcel, desc: 'Wide description, photo/PDF upload & video player' },
                    { tab: 'library', icon: '📚', title: dict.navLibrary, desc: 'Islamic books, Noorani Qaida, PDF & photo uploads' }
                  ].map(tile => (
                    <div key={tile.tab} onClick={() => setActiveTab(tile.tab)} className="cursor-pointer bg-ivoryCard dark:bg-nightCard p-4 rounded-2xl border border-amber-400/50 hover:border-emerald-600 shadow-sm transition active:scale-95">
                      <span className="text-2xl block mb-1.5">{tile.icon}</span>
                      <h4 className="font-extrabold text-xs sm:text-sm">{tile.title}</h4>
                      <p className="text-[11px] text-slate-500 mt-1">{tile.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ==================== TAB 2: UNLIMITED-YEAR NAMAZ JANTRI ==================== */}
            {activeTab === 'jantri' && (
              <div className="space-y-5">
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border border-amber-400/50 shadow-md flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-extrabold text-emerald-950 dark:text-white">⏰ {dict.jantriHeading}</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">Location: <strong>{tVal(activeLoc.name)}</strong> • Maslak: <strong>{isHanafi ? 'Hanafi (हनफ़ी)' : 'Shafi\'i (शाफ़ई)'}</strong></p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 no-print">
                    <div className="inline-flex items-center bg-parchment dark:bg-emerald-950 border border-amber-400 rounded-xl overflow-hidden">
                      <button type="button" onClick={() => setJantriYear(y => y - 1)} className="px-2.5 py-2 font-extrabold text-xs">-</button>
                      <input type="number" value={jantriYear} onChange={e => setJantriYear(parseInt(e.target.value, 10) || jantriYear)} className="w-20 text-center bg-transparent text-xs font-extrabold focus:outline-none" />
                      <button type="button" onClick={() => setJantriYear(y => y + 1)} className="px-2.5 py-2 font-extrabold text-xs">+</button>
                    </div>
                    <select value={jantriMonth} onChange={e => { setJantriFullYear(false); setJantriMonth(parseInt(e.target.value, 10)); }} className="px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300 text-xs font-bold">
                      {MONTHS_GUIDE.map((m, i) => <option key={i} value={i}>{tVal(m.en)}</option>)}
                    </select>
                    <button type="button" onClick={() => { const n = new Date(); setJantriYear(n.getFullYear()); setJantriMonth(n.getMonth()); setJantriFullYear(false); }} className="px-3 py-2 rounded-xl bg-amber-100 text-emerald-950 border border-amber-400 text-xs font-bold">Today</button>
                    <button type="button" onClick={() => setJantriFullYear(!jantriFullYear)} className="px-3.5 py-2 rounded-xl bg-emerald-100 text-emerald-950 border border-emerald-400 text-xs font-extrabold">
                      {jantriFullYear ? 'Single Month View' : 'Full Year (12 Months)'}
                    </button>
                    <button type="button" onClick={() => window.print()} className="px-3.5 py-2 rounded-xl bg-amber-400 text-emerald-950 text-xs font-extrabold shadow">🖨 Print</button>
                  </div>
                </div>
                <div className="space-y-6">
                  {jantriFullYear ? MONTHS_GUIDE.map((_, i) => renderJantriMonthBox(i)) : renderJantriMonthBox(jantriMonth)}
                </div>
              </div>
            )}

            {/* ==================== TAB 3: UNLIMITED-YEAR 3-MODE CALENDAR ==================== */}
            {activeTab === 'calendar' && (
              <div className="space-y-6">
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border border-amber-400/50 shadow-md flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-extrabold text-emerald-950 dark:text-white">📅 {dict.calHeading}</h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      { id: 'urdu', lbl: 'उर्दू (हिजरी) कैलेंडर' },
                      { id: 'english', lbl: 'अंग्रेज़ी कैलेंडर' },
                      { id: 'hindi', lbl: 'हिंदी कैलेंडर' }
                    ].map(m => (
                      <button key={m.id} type="button" onClick={() => {
                        setCalMode(m.id);
                        const n = new Date();
                        if (m.id === 'urdu') { const h = gregorianToHijriDate(n, hijriOffset); setCalYear(h.year); setCalMonth(h.monthIdx); }
                        else { setCalYear(n.getFullYear()); setCalMonth(n.getMonth()); }
                      }} className={`px-3.5 py-2 rounded-xl text-xs font-bold ${calMode === m.id ? 'bg-emeraldDeep text-white shadow' : 'bg-parchment dark:bg-emerald-950 border border-amber-300'}`}>
                        {m.lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-4 sm:p-5 border border-amber-300/60 shadow-lg space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button type="button" onClick={() => setCalMonth(m => (m + 11) % 12)} className="px-3.5 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300 text-xs font-bold">◀ Prev</button>
                    <div className="flex flex-wrap items-center gap-2">
                      <select value={calMonth} onChange={e => setCalMonth(parseInt(e.target.value, 10))} className="px-3.5 py-2 rounded-xl bg-emeraldDeep text-white text-xs sm:text-sm font-bold border border-amber-400">
                        {MONTHS_GUIDE.map((m, i) => (
                          <option key={i} value={i}>
                            {calMode === 'urdu' ? `${i + 1}. ${m.hi} (${m.ur})` : calMode === 'hindi' ? tVal(m.hindiCal) : tVal(m.en)}
                          </option>
                        ))}
                      </select>
                      <div className="inline-flex items-center bg-parchment dark:bg-emerald-950 border border-amber-400 rounded-xl overflow-hidden">
                        <button type="button" onClick={() => setCalYear(y => y - 1)} className="px-2.5 py-2 font-extrabold text-xs">-</button>
                        <input type="number" value={calYear} onChange={e => setCalYear(parseInt(e.target.value, 10) || calYear)} className="w-24 text-center bg-transparent text-xs sm:text-sm font-extrabold focus:outline-none" />
                        <button type="button" onClick={() => setCalYear(y => y + 1)} className="px-2.5 py-2 font-extrabold text-xs">+</button>
                      </div>
                      <button type="button" onClick={() => { const n = new Date(); if (calMode === 'urdu') { const h = gregorianToHijriDate(n, hijriOffset); setCalYear(h.year); setCalMonth(h.monthIdx); } else { setCalYear(n.getFullYear()); setCalMonth(n.getMonth()); } }} className="px-3 py-2 rounded-xl bg-amber-100 text-emerald-950 border border-amber-400 text-xs font-bold">Today</button>
                    </div>
                    <button type="button" onClick={() => setCalMonth(m => (m + 1) % 12)} className="px-3.5 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300 text-xs font-bold">Next ▶</button>
                  </div>
                  {renderCalendarGrid()}
                </div>
              </div>
            )}

            {/* ==================== TAB 4: COMPLETE PROPHETIC FAMILY TREE ==================== */}
            {activeTab === 'tree' && (
              <div className="space-y-6">
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border border-amber-400/50 shadow-md flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-extrabold text-emerald-950 dark:text-white">🌳 {dict.treeHeading}</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">हज़रत आदम (अलैहिस्सलाम) से हुज़ूर ﷺ तक की 88 पीढ़ियाँ, सभी अज़वाज-ए-मुतह्हरात व औलाद एक ही ब्रैकेट में।</p>
                  </div>
                  <button type="button" onClick={() => window.print()} className="px-3.5 py-2 rounded-xl bg-amber-400 text-emerald-950 text-xs font-extrabold shadow no-print">🖨 Print Tree</button>
                </div>

                <div className="bg-ivoryCard dark:bg-nightCard rounded-3xl p-5 sm:p-8 border-2 border-goldAntique shadow-xl space-y-6">
                  {familyTreeData.lineageStages.map((stg, sIdx) => (
                    <div key={sIdx} className="border-2 border-emerald-700/50 rounded-2xl p-4 bg-parchment/70 dark:bg-emerald-950/50">
                      <div className="text-center mb-3">
                        <span className={`${stg.badge} text-xs font-extrabold px-3 py-1 rounded-full`}>{stg.title}</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
                        {stg.nodes.map((node, i) => (
                          <Fragment key={i}>
                            <button type="button" onClick={() => selectFamilyTreeNode(node, { kind: 'lineage', stageIndex: sIdx, nodeIndex: i })} className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-nightCard border border-amber-400/70 hover:bg-emeraldDeep hover:text-white font-bold transition shadow-sm">
                              {node.name}
                            </button>
                            {i < stg.nodes.length - 1 && <span className="text-amber-600 font-extrabold">→</span>}
                          </Fragment>
                        ))}
                      </div>
                    </div>
                  ))}

                  <div className="border-4 border-goldAntique rounded-3xl p-5 bg-gradient-to-b from-emeraldDeep to-emerald-950 text-white shadow-2xl space-y-5">
                    <div className="text-center border-b border-amber-400/40 pb-4">
                      <span className="font-arabic text-2xl sm:text-3xl text-amber-300 block" dir="rtl">مُحَمَّدٌ رَسُولُ اللّٰهِ خَاتَمُ النَّبِيِّينَ ﷺ</span>
                      <h3 className="text-xl sm:text-2xl font-black text-white mt-1">{familyTreeData.lineageStages[2].nodes.at(-1).name.replace(/^\d+\.\s*/, '')}</h3>
                      <p className="text-xs text-emerald-200 mt-1">वालिद-ए-मुहतरम: हज़रत अब्दुल्लाह (रज़ि.) • वालिदा-ए-माजिदा: हज़रत आमिना बिन्ते वहब (रज़ि.)</p>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                      <div className="bg-emerald-900/75 border-2 border-amber-400/60 rounded-2xl p-4 space-y-2.5">
                        <h4 className="text-sm font-extrabold text-amber-300 border-b border-amber-400/30 pb-2">👑 अज़वाज-ए-मुतह्हरात (उम्मुल मोमिनीन / पत्नियाँ)</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                          {familyTreeData.wives.map((w, i) => (
                            <button key={i} type="button" onClick={() => selectFamilyTreeNode(w, { kind: 'wife', nodeIndex: i })} className="text-left p-2 rounded-xl bg-emerald-950/70 hover:bg-amber-400 hover:text-emerald-950 border border-amber-400/40 font-semibold transition">
                              {w.name}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="bg-emerald-900/75 border-2 border-amber-400/60 rounded-2xl p-4 space-y-2.5">
                        <h4 className="text-sm font-extrabold text-amber-300 border-b border-amber-400/30 pb-2">🌟 औलाद-ए-मुबारक (3 शहज़ादे व 4 शहज़ादियाँ) और नवासे</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                          {familyTreeData.children.map((c, i) => (
                            <button key={i} type="button" onClick={() => selectFamilyTreeNode(c, { kind: 'child', nodeIndex: i })} className="text-left p-2.5 rounded-xl bg-emerald-950/70 hover:bg-amber-400 hover:text-emerald-950 border border-amber-400/40 font-semibold transition">
                              {c.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border-l-4 border-emeraldDeep dark:border-amber-400 shadow-lg">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-extrabold text-emerald-950 dark:text-white">{selectedTreeNode.name}</h3>
                    {isAdmin && !treeEditDraft && (
                      <button type="button" onClick={() => setTreeEditDraft({ name: selectedTreeNode.name, bio: selectedTreeNode.bio })} className="px-3 py-1.5 rounded-lg bg-amber-400 text-emerald-950 text-xs font-bold">
                        ✎ {dict.edit}
                      </button>
                    )}
                  </div>
                  {treeEditDraft ? (
                    <div className="mt-3 space-y-2">
                      <input
                        type="text"
                        value={treeEditDraft.name}
                        onChange={event => setTreeEditDraft({ ...treeEditDraft, name: event.target.value })}
                        aria-label="Family member name"
                        className="w-full px-3 py-2 rounded-lg bg-white dark:bg-nightCard border border-amber-300 text-sm"
                      />
                      <textarea
                        rows="3"
                        value={treeEditDraft.bio}
                        onChange={event => setTreeEditDraft({ ...treeEditDraft, bio: event.target.value })}
                        aria-label="Family member details"
                        className="w-full px-3 py-2 rounded-lg bg-white dark:bg-nightCard border border-amber-300 text-sm"
                      />
                      <div className="flex gap-2">
                        <button type="button" disabled={treeSaving} onClick={saveFamilyTreeNode} className="px-3 py-1.5 rounded-lg bg-emeraldDeep text-white text-xs font-bold disabled:opacity-60">
                          {treeSaving ? 'Saving…' : dict.save}
                        </button>
                        <button type="button" disabled={treeSaving} onClick={() => setTreeEditDraft(null)} className="px-3 py-1.5 rounded-lg border border-amber-400 text-xs font-bold disabled:opacity-60">
                          {dict.cancel}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-slate-700 dark:text-slate-200 mt-1 whitespace-pre-wrap">{selectedTreeNode.bio}</p>
                  )}
                </div>
              </div>
            )}

            {/* ==================== TAB 5: MONTHLY EXCEL SHEET (WITH PHOTO / PDF / TEXT UPLOAD COLUMN) ==================== */}
            {activeTab === 'excel' && (
              <div className="space-y-4">
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border border-amber-400/50 shadow-md flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-extrabold text-emerald-950 dark:text-white">📊 {dict.excelHeading}</h2>
                  </div>
                  {isAdmin && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => {
                        const nid = Date.now();
                        const num = String(excelRows.length + 1);
                        const next = [...excelRows, { id: nid, sr: { hi: num, ur: num, en: num }, month: { hi: 'नया महीना', ur: 'نیا مہینہ', en: 'New Month' }, date: { hi: 'तारीख', ur: 'تاریخ', en: 'Date' }, topic: { hi: 'नया टॉपिक', ur: 'نیا ٹاپک', en: 'New Topic' }, desc: { hi: 'यहाँ विस्तृत विवरण लिखें', ur: 'یہاں تفصیلی وضاحت لکھیں', en: 'Enter detailed description' }, attachment: null, video: '', book: '' }];
                        setExcelRows(next); setAppValue('ip_excel_rows_v2', JSON.stringify(next)); setEditingExcelId(nid);
                      }} className="px-3.5 py-2 rounded-xl bg-emeraldDeep text-white text-xs font-bold">+ Add Row</button>
                      <button type="button" onClick={() => {
                        const k = 'c_' + Date.now();
                        const nextC = [...excelCols, { key: k, label: { hi: 'अतिरिक्त कॉलम', ur: 'اضافی کالم', en: 'Extra Column' } }];
                        setExcelCols(nextC); setAppValue('ip_excel_cols_v2', JSON.stringify(nextC));
                      }} className="px-3.5 py-2 rounded-xl bg-amber-400 text-emerald-950 text-xs font-extrabold">+ Add Column</button>
                    </div>
                  )}
                </div>
                <input type="text" value={excelFilter} onChange={e => setExcelFilter(e.target.value)} placeholder={hint('excelSearch')} className="w-full px-4 py-2.5 rounded-xl bg-ivoryCard dark:bg-nightCard border border-amber-300/60 text-xs sm:text-sm" />
                {renderDynamicSheet(excelCols, excelRows, setExcelRows, 'ip_excel_rows_v2', excelFilter, editingExcelId, setEditingExcelId, setExcelCols, 'ip_excel_cols_v2')}
              </div>
            )}

            {/* ==================== TAB 6: IMPORTANT TOPICS SHEET (WITH PHOTO / PDF / TEXT UPLOAD COLUMN) ==================== */}
            {activeTab === 'imp' && (
              <div className="space-y-4">
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border border-amber-400/50 shadow-md flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-extrabold text-emerald-950 dark:text-white">⭐ {dict.impHeading}</h2>
                  </div>
                  {isAdmin && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => {
                        const nid = Date.now();
                        const num = String(impRows.length + 1);
                        const next = [...impRows, { id: nid, sr: { hi: num, ur: num, en: num }, category: { hi: 'इस्लामी ज्ञान', ur: 'اسلامی علم', en: 'Islamic Knowledge' }, topic: { hi: 'नया महत्वपूर्ण विषय', ur: 'نیا اہم موضوع', en: 'New Important Topic' }, desc: { hi: 'यहाँ विस्तृत विवरण लिखें', ur: 'یہاں تفصیلی وضاحت لکھیں', en: 'Enter detailed explanation' }, attachment: null, video: '', book: '' }];
                        setImpRows(next); setAppValue('ip_imp_rows_v2', JSON.stringify(next)); setEditingImpId(nid);
                      }} className="px-3.5 py-2 rounded-xl bg-emeraldDeep text-white text-xs font-bold">+ Add Topic Row</button>
                      <button type="button" onClick={() => {
                        const k = 'c_' + Date.now();
                        const nextC = [...impCols, { key: k, label: { hi: 'अतिरिक्त कॉलम', ur: 'اضافی کالم', en: 'Extra Column' } }];
                        setImpCols(nextC); setAppValue('ip_imp_cols_v2', JSON.stringify(nextC));
                      }} className="px-3.5 py-2 rounded-xl bg-amber-400 text-emerald-950 text-xs font-extrabold">+ Add Column</button>
                    </div>
                  )}
                </div>
                <input type="text" value={impFilter} onChange={e => setImpFilter(e.target.value)} placeholder={hint('impSearch')} className="w-full px-4 py-2.5 rounded-xl bg-ivoryCard dark:bg-nightCard border border-amber-300/60 text-xs sm:text-sm" />
                {renderDynamicSheet(impCols, impRows, setImpRows, 'ip_imp_rows_v2', impFilter, editingImpId, setEditingImpId, setImpCols, 'ip_imp_cols_v2')}
              </div>
            )}

            {/* ==================== TAB 7: LIBRARY (WORKING ADD BOOK + FILE/PHOTO/PDF/TEXT UPLOAD) ==================== */}
            {activeTab === 'library' && (
              <div className="space-y-5">
                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-5 border border-amber-400/50 shadow-md flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-extrabold text-emerald-950 dark:text-white">📚 {dict.libHeading}</h2>
                    {/* <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">किताबें, नूरानी क़ायदा, PDF, फोटो और इस्लामी साहित्य पढ़ें या डाउनलोड करें।</p> */}
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        if (showLibAddForm) { resetLibForm(); setShowLibAddForm(false); }
                        else { resetLibForm(); setShowLibAddForm(true); }
                      }}
                      className="px-4 py-2.5 rounded-xl bg-emeraldDeep hover:bg-emerald-800 text-amber-300 border border-amber-400 text-xs sm:text-sm font-extrabold shadow"
                    >
                      {showLibAddForm ? '✕ फ़ॉर्म बंद करें' : '+ नई किताब / फ़ाइल जोड़ें (Add Book)'}
                    </button>
                  )}
                </div>

                {/* ADMIN ADD / EDIT BOOK & FILE UPLOAD FORM */}
                {isAdmin && showLibAddForm && (
                  <form onSubmit={handleLibrarySubmit} className="bg-ivoryCard dark:bg-nightCard rounded-2xl border-2 border-amber-500 p-5 shadow-xl space-y-4">
                    <div className="flex items-center justify-between border-b border-amber-300/60 pb-2">
                      <h3 className="text-base sm:text-lg font-extrabold text-emerald-950 dark:text-amber-300">
                        {editingLibId ? '✎ किताब / फ़ाइल संपादित करें (Edit Book)' : '📥 लाइब्रेरी में नई किताब / फोटो / PDF / टेक्स्ट जोड़ें'}
                      </h3>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div>
                        <label className="font-bold block mb-1">किताब का नाम (हिंदी) *</label>
                        <input type="text" value={libForm.titleHi} onChange={e => setLibForm({ ...libForm, titleHi: e.target.value })} placeholder={hint('libraryTitleHi')} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      </div>
                      <div dir="rtl">
                        <label className="font-bold block mb-1">کتاب کا نام (اردو)</label>
                        <input type="text" value={libForm.titleUr} onChange={e => setLibForm({ ...libForm, titleUr: e.target.value })} placeholder={hint('libraryTitleUr')} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      </div>
                      <div>
                        <label className="font-bold block mb-1">Book Title (English)</label>
                        <input type="text" value={libForm.titleEn} onChange={e => setLibForm({ ...libForm, titleEn: e.target.value })} placeholder={hint('libraryTitleEn')} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div>
                        <label className="font-bold block mb-1">लेखक / प्रकाशक (Author)</label>
                        <input type="text" value={libForm.author} onChange={e => setLibForm({ ...libForm, author: e.target.value })} placeholder={hint('author')} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      </div>
                      <div>
                        <label className="font-bold block mb-1">किताब / PDF / वेबसाइट लिंक (URL)</label>
                        <input type="text" value={libForm.linkUrl} onChange={e => setLibForm({ ...libForm, linkUrl: e.target.value })} placeholder="https://..." className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      </div>
                      <div>
                        <label className="font-bold block mb-1">YouTube वीडियो लिंक (वैकल्पिक)</label>
                        <input type="text" value={libForm.youtubeUrl} onChange={e => setLibForm({ ...libForm, youtubeUrl: e.target.value })} placeholder="https://youtube.com/watch?v=..." className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      </div>
                    </div>

                    {/* DIRECT LOCAL FILE UPLOAD (PHOTO / PDF / TEXT / DOC) */}
                    <div className="bg-emerald-50/90 dark:bg-emerald-950/80 border-2 border-dashed border-emerald-600 rounded-2xl p-4 space-y-2">
                      <label className="text-xs sm:text-sm font-extrabold text-emerald-950 dark:text-amber-300 block">
                        📎 अपने मोबाइल या कंप्यूटर से सीधे फ़ाइल अपलोड करें (फोटो JPG/PNG, PDF किताब, या Text फ़ाइल):
                      </label>
                      <div className="flex flex-wrap items-center gap-3">
                        <input
                          type="file"
                          accept="image/*,.pdf,.txt,.doc,.docx"
                          onChange={handleLibraryFileSelect}
                          className="text-xs file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-extrabold file:bg-emeraldDeep file:text-white hover:file:bg-emerald-800 cursor-pointer"
                        />
                        {libForm.uploadedFile && (
                          <div className="inline-flex items-center gap-2 bg-white dark:bg-nightCard px-3 py-1.5 rounded-xl border border-amber-400 text-xs font-bold">
                            <span>✅ {libForm.uploadedFile.name} ({libForm.uploadedFile.sizeKB} KB)</span>
                            <button type="button" onClick={() => setLibForm({ ...libForm, uploadedFile: null })} className="text-red-600 font-extrabold">✕</button>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <textarea rows="2" value={libForm.descHi} onChange={e => setLibForm({ ...libForm, descHi: e.target.value })} placeholder={hint('libraryDescHi')} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      <textarea rows="2" dir="rtl" value={libForm.descUr} onChange={e => setLibForm({ ...libForm, descUr: e.target.value })} placeholder={hint('libraryDescUr')} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                      <textarea rows="2" value={libForm.descEn} onChange={e => setLibForm({ ...libForm, descEn: e.target.value })} placeholder={hint('libraryDescEn')} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300" />
                    </div>

                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => { resetLibForm(); setShowLibAddForm(false); }} className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-bold">{dict.cancel}</button>
                      <button type="submit" disabled={librarySaving} className="px-6 py-2.5 rounded-xl bg-emeraldDeep text-white text-xs sm:text-sm font-extrabold shadow disabled:opacity-60">
                        {librarySaving ? '⏳ अनुवाद और सेव हो रहा है...' : `✅ ${editingLibId ? 'बदलाव सेव करें' : 'लाइब्रेरी में सेव व प्रकाशित करें'}`}
                      </button>
                    </div>
                  </form>
                )}

                {/* Library Search Bar */}
                <input
                  type="text"
                  value={libSearch}
                  onChange={e => setLibSearch(e.target.value)}
                  placeholder={hint('librarySearch')}
                  className="w-full px-4 py-2.5 rounded-xl bg-ivoryCard dark:bg-nightCard border border-amber-300/60 text-xs sm:text-sm"
                />

                {/* Library Cards Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {filteredLibrary.map(b => {
                    const hasImg = b.uploadedFile && b.uploadedFile.mime && b.uploadedFile.mime.startsWith('image/');
                    return (
                      <div key={b.id} className="bg-ivoryCard dark:bg-nightCard rounded-2xl border border-amber-300/60 p-5 shadow-md flex flex-col justify-between space-y-3">
                        <div className="space-y-2">
                          {hasImg && (
                            <img
                              src={b.uploadedFile.dataUrl}
                              alt={tVal(b.title)}
                              onClick={() => openMedia(tVal(b.title), b.linkUrl, tVal(b.desc), b.uploadedFile)}
                              className="w-full h-40 object-cover rounded-xl border border-amber-300 cursor-pointer"
                            />
                          )}
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="text-base font-extrabold text-emerald-950 dark:text-white">{tVal(b.title)}</h3>
                            {b.uploadedFile && (
                              <span className="text-[10px] font-bold bg-amber-200 text-emerald-950 px-2 py-0.5 rounded-full shrink-0">
                                {hasImg ? '🖼️ Photo' : b.uploadedFile.isText ? '📄 Text' : '📕 PDF/File'}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-emerald-700 dark:text-amber-300 font-semibold">{b.author}</p>
                          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{tVal(b.desc)}</p>
                          {b.uploadedFile && (
                            <p className="text-[11px] font-mono text-slate-500 truncate">📎 {b.uploadedFile.name} ({b.uploadedFile.sizeKB} KB)</p>
                          )}
                        </div>

                        <div className="space-y-2 pt-2 border-t border-amber-200/50">
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => openMedia(tVal(b.title), b.linkUrl, tVal(b.desc), b.uploadedFile)}
                              className="flex-1 py-2 px-3 rounded-xl bg-emeraldDeep hover:bg-emerald-800 text-white text-xs font-bold shadow"
                            >
                              {b.uploadedFile ? `📂 ${dict.viewFile}` : `📖 ${dict.openHere}`}
                            </button>
                            {b.youtubeUrl && (
                              <button
                                type="button"
                                onClick={() => openMedia(tVal(b.title), b.youtubeUrl, tVal(b.desc))}
                                className="py-2 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow"
                              >
                                ▶ Video
                              </button>
                            )}
                          </div>

                          {isAdmin && (
                            <div className="flex items-center justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingLibId(b.id);
                                  setLibForm({
                                    titleHi: b.title?.hi || '',
                                    titleUr: b.title?.ur || '',
                                    titleEn: b.title?.en || '',
                                    author: b.author || '',
                                    categoryHi: b.category?.hi || 'इस्लामी किताब',
                                    categoryUr: b.category?.ur || 'اسلامی کتاب',
                                    categoryEn: b.category?.en || 'Islamic Book',
                                    descHi: b.desc?.hi || '',
                                    descUr: b.desc?.ur || '',
                                    descEn: b.desc?.en || '',
                                    linkUrl: b.linkUrl || '',
                                    youtubeUrl: b.youtubeUrl || '',
                                    uploadedFile: b.uploadedFile || null
                                  });
                                  setShowLibAddForm(true);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-amber-400 text-emerald-950 text-xs font-extrabold"
                              >
                                ✎ {dict.edit}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  saveLibraryList(libraryItems.filter(x => x.id !== b.id));
                                  notify('किताब हटा दी गई।');
                                }}
                                className="px-2.5 py-1 rounded-lg bg-red-600 text-white text-xs font-bold"
                              >
                                🗑️ {dict.deleteLbl}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ==================== TAB 8: WORD, NOTEPAD & NUMBERS ==================== */}
            {activeTab === 'wordpad' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl border border-amber-400/50 shadow-lg overflow-hidden">
                    <div className="bg-emeraldDeep text-white px-5 py-3.5 font-bold text-base">📝 इस्लामी लेख व ख़ुत्बा (Word Articles)</div>
                    <div className="p-4 space-y-3">
                      {isAdmin && (
                        <div className="bg-parchment dark:bg-emerald-950/60 p-3.5 rounded-xl border border-amber-400 space-y-2">
                          <input type="text" value={newDocTitle} onChange={e => setNewDocTitle(e.target.value)} placeholder={hint('articleTitle')} className="w-full px-3 py-2 rounded-xl bg-white dark:bg-nightCard border border-amber-300 text-xs font-bold" />
                          <RichTextEditor value={newDocBody} onChange={setNewDocBody} placeholder={hint('articleBody')} />
                          <button type="button" disabled={aiLoadingField === 'article'} onClick={publishArticle} className="w-full py-2 rounded-xl bg-emeraldDeep text-white text-xs font-bold disabled:opacity-60">
                            {aiLoadingField === 'article' ? '⏳ Translating and publishing...' : 'Publish Article'}
                          </button>
                        </div>
                      )}
                      {wordDocs.map(d => (
                        <div key={d.id} className="p-3.5 rounded-xl bg-parchment dark:bg-emerald-950/60 border border-amber-300/60">
                          <div className="flex justify-between text-xs font-extrabold text-emerald-900 dark:text-amber-300">
                            <span>{tVal(d.title)}</span><span>{d.date}</span>
                          </div>
                          <div className="rich-text-content text-xs sm:text-sm mt-1.5">{renderRichText(tVal(d.body))}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl border border-amber-400/50 shadow-lg overflow-hidden">
                    <div className="bg-amber-700 text-white px-5 py-3.5 font-bold text-base">✍️ पब्लिक नोटपैड (Public Notepad)</div>
                    <div className="p-4 space-y-3">
                      <form onSubmit={submitCommunityNote} className="bg-parchment dark:bg-emerald-950/60 p-3.5 rounded-xl border border-amber-300/60 space-y-2">
                        <input type="text" required value={noteAuthor} onChange={e => setNoteAuthor(e.target.value)} placeholder={hint('noteName')} className="w-full px-3 py-2 rounded-lg bg-white dark:bg-nightCard border border-amber-200 text-xs" />
                        <textarea rows="2" required value={noteText} onChange={e => setNoteText(e.target.value)} placeholder={hint('noteMessage')} className="w-full px-3 py-2 rounded-lg bg-white dark:bg-nightCard border border-amber-200 text-xs" />
                        <button type="submit" className="w-full py-2 rounded-xl bg-amber-500 text-emerald-950 font-extrabold text-xs shadow">नोट भेजें</button>
                      </form>
                      {notes.filter(n => isAdmin || n.approved).map(n => (
                        <div key={n.id} className="p-3 rounded-xl bg-parchment/70 dark:bg-emerald-950/50 border border-amber-200/60">
                          <div className="flex justify-between text-xs font-bold">
                            <span className="text-emerald-900 dark:text-amber-300">{n.author}</span>
                            <span className="text-slate-500">{n.date}</span>
                          </div>
                          <p className="text-xs sm:text-sm mt-1">{n.text}</p>
                          {isAdmin && !n.approved && (
                            <button type="button" onClick={() => approveCommunityNote(n.id)} className="mt-2 px-2.5 py-1 rounded bg-emerald-600 text-white text-xs font-bold">Approve</button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="lg:col-span-2 bg-ivoryCard dark:bg-nightCard rounded-2xl border border-amber-300/60 shadow-lg overflow-hidden">
                    <div className="bg-emeraldDeep text-white px-4 py-3 font-bold text-sm">12 इस्लामी (अरबी-उर्दू) और अंग्रेज़ी महीनों के नाम</div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs sm:text-sm">
                        <thead className="bg-parchment dark:bg-emerald-950 font-bold">
                          <tr><th className="p-3">No.</th><th className="p-3 text-right">Arabic</th><th className="p-3 text-right">Urdu</th><th className="p-3">Hindi</th><th className="p-3">English</th></tr>
                        </thead>
                        <tbody className="divide-y divide-amber-200/50">
                          {MONTHS_GUIDE.map(m => (
                            <tr key={m.no}>
                              <td className="p-3 font-bold">{m.no}</td>
                              <td className="p-3 font-arabic text-xl text-right text-emerald-950 dark:text-amber-200" dir="rtl">{m.ar}</td>
                              <td className="p-3 font-urdu text-base text-right text-emerald-900 dark:text-emerald-200" dir="rtl">{m.ur}</td>
                              <td className="p-3 font-semibold">{m.hi}</td>
                              <td className="p-3">{m.enName}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl border border-amber-300/60 shadow-lg overflow-hidden">
                    <div className="bg-amber-700 text-white px-4 py-3 font-bold text-sm">अरबी व उर्दू गिनती चार्ट</div>
                    <div className="p-3 space-y-2 max-h-[460px] overflow-y-auto">
                      {COUNTING_GUIDE.map((c, idx) => (
                        <div key={idx} className="p-2.5 rounded-xl bg-parchment dark:bg-emerald-950/60 border border-amber-200/60 flex items-center justify-between">
                          <span className="font-bold text-xs">{c.hi}</span>
                          <div className="flex items-center gap-3">
                            <span className="font-urdu text-sm text-emerald-800 dark:text-emerald-300" dir="rtl">{c.ur}</span>
                            <span className="font-arabic text-lg font-bold text-amber-800 dark:text-amber-300" dir="rtl">{c.ar}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ==================== TAB 9: QIBLA COMPASS & TASBIH ==================== */}
            {activeTab === 'qibla' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="relative overflow-hidden rounded-[2rem] border border-emerald-500/30 bg-gradient-to-br from-emerald-950 via-emerald-900 to-slate-950 p-5 sm:p-7 text-white shadow-2xl">
                  <div className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-amber-400/10 blur-3xl" />
                  <div className="relative z-10 flex flex-col items-center text-center">
                    <span className="rounded-full border border-amber-300/30 bg-white/5 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-200">
                      🧭 {dict.compassLocation}
                    </span>
                    <h3 className="mt-3 text-2xl font-black tracking-tight">{dict.qiblaTitle}</h3>
                    <p className="mt-1 text-sm font-semibold text-emerald-100">{tVal(activeLoc.name)}</p>

                    <div className="my-5 w-full max-w-[19rem] rounded-full bg-black/20 p-2 shadow-inner ring-1 ring-white/10">
                      <svg
                        viewBox="0 0 300 300"
                        role="img"
                        aria-label={`${dict.compassBearing}: ${qiblaBearing}°, ${tVal(qiblaDir)}`}
                        className="block h-auto w-full drop-shadow-[0_12px_24px_rgba(0,0,0,0.35)]"
                      >
                        <defs>
                          <radialGradient id="compass-face" cx="45%" cy="35%">
                            <stop offset="0%" stopColor="#f8fafc" />
                            <stop offset="100%" stopColor="#d1d5db" />
                          </radialGradient>
                          <linearGradient id="qibla-pointer" x1="0" x2="1" y1="0" y2="1">
                            <stop offset="0%" stopColor="#fcd34d" />
                            <stop offset="100%" stopColor="#f59e0b" />
                          </linearGradient>
                        </defs>
                        <circle cx="150" cy="150" r="146" fill="#022c22" stroke="#d6a83b" strokeWidth="3" />
                        <circle cx="150" cy="150" r="132" fill="url(#compass-face)" stroke="#a8a29e" strokeWidth="1.5" />
                        <g transform={`rotate(${-compassDisplayHeading} 150 150)`}>
                          <circle cx="150" cy="150" r="112" fill="none" stroke="#047857" strokeOpacity="0.18" strokeWidth="1" />
                          {Array.from({ length: 48 }, (_, index) => {
                            const major = index % 6 === 0;
                            return (
                              <line
                                key={index}
                                x1="150"
                                y1="23"
                                x2="150"
                                y2={major ? '39' : '31'}
                                transform={`rotate(${index * 7.5} 150 150)`}
                                stroke={major ? '#064e3b' : '#64748b'}
                                strokeOpacity={major ? '0.95' : '0.55'}
                                strokeWidth={major ? '2.5' : '1.25'}
                                strokeLinecap="round"
                              />
                            );
                          })}
                          <text x="150" y="67" textAnchor="middle" className="fill-red-700 text-[19px] font-black">N</text>
                          <text x="233" y="156" textAnchor="middle" className="fill-emerald-950 text-[15px] font-extrabold">E</text>
                          <text x="150" y="249" textAnchor="middle" className="fill-emerald-950 text-[15px] font-extrabold">S</text>
                          <text x="67" y="156" textAnchor="middle" className="fill-emerald-950 text-[15px] font-extrabold">W</text>
                        </g>
                        <path d="M150 5 139 25 150 20 161 25Z" fill="#ef4444" stroke="#fee2e2" strokeWidth="1" />
                        <g transform={`rotate(${qiblaBearing - compassDisplayHeading} 150 150)`}>
                          <path d="M150 75 169 143 150 130 131 143Z" fill="url(#qibla-pointer)" stroke="#92400e" strokeWidth="2" strokeLinejoin="round" />
                          <text x="150" y="104" textAnchor="middle" fontSize="18">🕋</text>
                        </g>
                        <circle cx="150" cy="150" r="15" fill="#064e3b" stroke="#fbbf24" strokeWidth="3" />
                        <circle cx="150" cy="150" r="4" fill="#fff7ed" />
                      </svg>
                    </div>

                    <div className="grid w-full max-w-sm grid-cols-2 gap-2">
                      <div className="rounded-xl border border-amber-300/20 bg-white/5 px-3 py-2">
                        <span className="block text-[9px] font-bold uppercase tracking-wider text-emerald-200">{dict.compassBearing}</span>
                        <strong className="mt-0.5 block text-lg font-black text-amber-300">{qiblaBearing}°</strong>
                      </div>
                      <div className="rounded-xl border border-amber-300/20 bg-white/5 px-3 py-2">
                        <span className="block text-[9px] font-bold uppercase tracking-wider text-emerald-200">{dict.compassHeading}</span>
                        <strong className="mt-0.5 block text-lg font-black text-amber-300">{compassHeading === null ? '—' : `${Math.round(compassHeading)}°`}</strong>
                      </div>
                    </div>
                    <p aria-live="polite" className="mt-3 min-h-5 text-xs font-semibold text-emerald-100">{compassStatusMessage}</p>
                    <button
                      type="button"
                      onClick={compassStatus === 'waiting' || compassStatus === 'live' ? stopCompassSensor : startCompassSensor}
                      className="mt-2 w-full max-w-sm rounded-xl border border-amber-300/60 bg-gradient-to-r from-amber-400 to-yellow-300 px-5 py-3 text-sm font-extrabold text-emerald-950 shadow-lg shadow-black/20 transition hover:brightness-105 active:scale-[0.99]"
                    >
                      {compassStatus === 'waiting' || compassStatus === 'live' ? `⏹ ${dict.compassStop}` : `🧭 ${dict.compassEnable}`}
                    </button>
                    <p className="mt-3 text-[10px] text-emerald-200/75">{tVal(qiblaDir)} · {dict.compassBearing}: {qiblaBearing}°</p>
                    <p className="mt-2 max-w-sm text-[10px] leading-relaxed text-emerald-100/70">{dict.compassCalibration}</p>
                  </div>
                </div>

                <div className="bg-ivoryCard dark:bg-nightCard rounded-2xl p-6 border border-amber-400/50 shadow-lg flex flex-col items-center justify-between text-center">
                  <div>
                    <span className="text-xs font-bold uppercase text-emerald-700 dark:text-emerald-400">डिजिटल तस्बीह काउंटर</span>
                    <p className="font-arabic text-2xl sm:text-3xl text-emerald-950 dark:text-amber-200 mt-4">سُبْحَانَ اللّٰهِ وَبِحَمْدِهِ</p>
                  </div>
                  <button type="button" onClick={() => setTasbih(t => t + 1)} className="my-4 w-44 h-44 rounded-full bg-gradient-to-b from-emeraldDeep to-emerald-950 border-8 border-goldAntique text-amber-300 shadow-2xl active:scale-95 transition flex flex-col items-center justify-center select-none">
                    <span className="text-5xl font-extrabold font-mono">{tasbih}</span>
                    <span className="text-xs text-emerald-200 mt-1">टैप करें (+1)</span>
                  </button>
                  <button type="button" onClick={() => setTasbih(0)} className="w-full max-w-xs py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-bold">रीसेट (0)</button>
                </div>
              </div>
            )}

            {/* ==================== TAB 10: CONTACT ==================== */}
            {activeTab === 'contact' && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {contacts.map(c => (
                    <div key={c.id} className="bg-ivoryCard dark:bg-nightCard p-4 rounded-2xl border border-amber-300/60 shadow-sm">
                      <h4 className="font-extrabold text-sm">{c.name}</h4>
                      <p className="text-xs text-slate-500 mt-0.5">{c.role}</p>
                      <p className="text-xs font-mono font-bold text-emerald-800 dark:text-amber-300 mt-2">{c.phone}</p>
                    </div>
                  ))}
                </div>
                <div className="bg-ivoryCard dark:bg-nightCard p-5 rounded-2xl border border-amber-400/50 shadow-md">
                  <h3 className="text-lg font-extrabold mb-3">संदेश भेजें</h3>
                  <form onSubmit={submitContactMessage} className="space-y-3">
                    <input type="text" name="name" required placeholder={hint('contactName')} className="w-full px-3.5 py-2.5 rounded-xl bg-parchment dark:bg-emerald-950/70 border border-amber-300/60 text-sm" />
                    <input type="tel" name="phone" required placeholder={hint('contactPhone')} className="w-full px-3.5 py-2.5 rounded-xl bg-parchment dark:bg-emerald-950/70 border border-amber-300/60 text-sm" />
                    <textarea rows="3" name="message" required placeholder={hint('contactMessage')} className="w-full px-3.5 py-2.5 rounded-xl bg-parchment dark:bg-emerald-950/70 border border-amber-300/60 text-sm" />
                    <button type="submit" className="w-full py-2.5 rounded-xl bg-emeraldDeep text-white font-bold text-sm shadow">संदेश भेजें</button>
                  </form>
                </div>
              </div>
            )}

            {/* ==================== TAB 11: SECRET WHATSAPP MEETING (ADMIN ONLY) ==================== */}
            {activeTab === 'secret' && isAdmin && (
              <div className="space-y-6">
                <div className="bg-gradient-to-r from-emeraldDeep to-emerald-900 text-white p-5 rounded-2xl border-2 border-amber-400 shadow-xl">
                  <span className="bg-amber-400 text-emerald-950 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">100% Confidential (Admin Only)</span>
                  <h2 className="text-xl sm:text-2xl font-extrabold mt-1">💬 मासिक मीटिंग व दोनों तरह के WhatsApp रिमाइंडर</h2>
                </div>
                <section className="bg-ivoryCard dark:bg-nightCard p-5 rounded-2xl border border-amber-400/60 shadow-lg space-y-3">
                  <h3 className="font-extrabold">Contact messages ({contactMessages.length})</h3>
                  {contactMessages.length === 0 ? (
                    <p className="text-sm text-slate-500">No contact messages yet.</p>
                  ) : contactMessages.map((message) => (
                    <article key={message.id} className="rounded-xl border border-amber-200 p-3">
                      <div className="flex flex-wrap justify-between gap-2 text-sm font-bold">
                        <span>{message.name} · {message.phone}</span>
                        <time className="text-xs text-slate-500">
                          {new Date(message.createdAt).toLocaleString()}
                        </time>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap text-sm">{message.message}</p>
                    </article>
                  ))}
                </section>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="bg-ivoryCard dark:bg-nightCard p-5 rounded-2xl border border-amber-400/60 shadow-lg space-y-3">
                    <input type="text" value={mtgTitle} onChange={e => setMeetingField('title', e.target.value)} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300 text-xs font-bold" />
                    <div className="grid grid-cols-2 gap-2">
                      <input type="date" value={mtgDate} onChange={e => setMeetingField('date', e.target.value)} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300 text-xs" />
                      <input type="text" value={mtgTime} onChange={e => setMeetingField('time', e.target.value)} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300 text-xs" />
                    </div>
                    <input type="text" value={mtgLoc} onChange={e => setMeetingField('location', e.target.value)} className="w-full px-3 py-2 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-300 text-xs" />
                    <button type="button" onClick={() => {
                      const txt = `🕌 *Meeting Reminder*\nTopic: *${mtgTitle}*\nDate: *${mtgDate}*\nTime: *${mtgTime}*\nLocation: *${mtgLoc}*`;
                      const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
                      notify('Group reminder copied!');
                    }} className="w-full py-2.5 rounded-xl bg-amber-500 text-emerald-950 font-extrabold text-xs">
                      📋 Copy WhatsApp Group Reminder
                    </button>
                  </div>

                  <div className="lg:col-span-2 bg-ivoryCard dark:bg-nightCard p-5 rounded-2xl border border-amber-400/60 shadow-lg space-y-3">
                    <h3 className="font-extrabold text-base">WhatsApp सदस्य ({secretMembers.length})</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                      {secretMembers.map((m, i) => (
                        <div key={m.id} className="p-3 rounded-xl bg-parchment dark:bg-emerald-950/70 border border-amber-300/60 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-xs font-extrabold block truncate">{i + 1}. {m.name}</span>
                            <span className="text-[11px] font-mono text-slate-500">{m.phone}</span>
                          </div>
                          <button type="button" onClick={() => {
                            const msg = encodeURIComponent(`Assalamu Alaikum ${m.name},\n\nTopic: *${mtgTitle}*\nDate: *${mtgDate}*\nTime: *${mtgTime}*\nLocation: *${mtgLoc}*`);
                            window.open(`https://wa.me/${m.phone}?text=${msg}`, '_blank');
                          }} className="px-2.5 py-1.5 rounded-lg bg-green-600 text-white text-xs font-bold shrink-0">Send</button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </main>

          {/* MOBILE BOTTOM APP TAB BAR */}
          <div className="lg:hidden fixed bottom-0 inset-x-0 bg-emeraldDeep text-white border-t-2 border-goldAntique z-30 shadow-2xl no-print">
            <div className="grid grid-cols-5 py-1.5 px-1 text-center">
              {[
                { id: 'home', icon: '🕌', lbl: dict.navHome },
                { id: 'jantri', icon: '⏰', lbl: dict.navJantri },
                { id: 'calendar', icon: '📅', lbl: dict.navCalendar },
                { id: 'library', icon: '📚', lbl: dict.navLibrary },
                { id: 'qibla', icon: '🧭', lbl: dict.navQibla }
              ].map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex flex-col items-center justify-center py-1 rounded-xl transition ${activeTab === item.id ? 'bg-amber-400 text-emerald-950 font-black' : 'text-emerald-100'}`}
                >
                  <span className="text-base leading-none">{item.icon}</span>
                  <span className="text-[10px] mt-1 truncate max-w-[64px]">{item.lbl}</span>
                </button>
              ))}
            </div>
          </div>

          {/* 10-DIGIT MASKED ADMIN LOGIN MODAL */}
          {showUnlockModal && (
            <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4 no-print">
              <div className="bg-ivoryCard dark:bg-nightCard rounded-3xl max-w-sm w-full p-6 border-2 border-amber-400 shadow-2xl text-center">
                <h3 className="text-lg font-extrabold">🔒 10-अंकीय एडमिन सिक्योरिटी कोड</h3>
                <p className="text-xs text-slate-500 mt-1">पोर्टल एडिट करने के लिए अपना गोपनीय सुरक्षा कोड दर्ज करें।</p>
                <input
                  type="password"
                  maxLength={10}
                  value={unlockInput}
                  onChange={e => setUnlockInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleUnlockSubmit(); }}
                  placeholder="••••••••••"
                  autoFocus
                  className="mt-4 w-full text-center text-xl tracking-[0.28em] font-mono py-2.5 rounded-xl bg-parchment dark:bg-emerald-950 border border-amber-400 focus:outline-none"
                />
                <div className="mt-4 flex gap-2">
                  <button type="button" onClick={() => setShowUnlockModal(false)} className="flex-1 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-bold">{dict.cancel}</button>
                  <button type="button" onClick={handleUnlockSubmit} className="flex-1 py-2.5 rounded-xl bg-emeraldDeep text-white text-xs font-bold">Unlock</button>
                </div>
              </div>
            </div>
          )}

          {/* PWA INSTALL GUIDE MODAL */}
          {showInstallGuideModal && (
            <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4 no-print">
              <div className="bg-ivoryCard dark:bg-nightCard rounded-3xl max-w-md w-full p-6 border-2 border-amber-400 shadow-2xl space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-extrabold">📲 Install Islamic Portal App</h3>
                  <button type="button" onClick={() => setShowInstallGuideModal(false)} className="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 text-xs font-bold">✕</button>
                </div>
                <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                  इस वेबसाइट को अपने मोबाइल या कंप्यूटर में <strong>App</strong> की तरह इंस्टॉल करने के लिए:
                </p>
                <ul className="text-xs space-y-2 bg-parchment dark:bg-emerald-950 p-3.5 rounded-2xl border border-amber-300/60">
                  <li><strong>Android (Chrome):</strong> ऊपर दाएँ कोने में <strong>⋮ (3 डॉट्स)</strong> दबाएं → <strong>"Add to Home screen" / "Install app"</strong> चुनें।</li>
                  <li><strong>iPhone / iPad (Safari):</strong> नीचे <strong>Share (⬆️)</strong> बटन दबाएं → <strong>"Add to Home Screen"</strong> चुनें।</li>
                  <li><strong>Desktop (Chrome / Edge):</strong> एड्रेस बार में दाईं ओर <strong>Install (⊕)</strong> आइकन पर क्लिक करें।</li>
                </ul>
                <button type="button" onClick={() => setShowInstallGuideModal(false)} className="w-full py-2.5 rounded-xl bg-emeraldDeep text-white text-xs font-extrabold">ठीक है / Got It</button>
              </div>
            </div>
          )}

          {/* UNIVERSAL IN-PAGE MEDIA / PHOTO / PDF / TEXT / YOUTUBE VIEWER MODAL */}
          {mediaModal && (
            <div className="fixed inset-0 bg-black/85 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-6 no-print">
              <div className="bg-ivoryCard dark:bg-nightCard rounded-3xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden border-2 border-amber-400 shadow-2xl">
                <div className="bg-emeraldDeep text-white px-5 py-3.5 flex items-center justify-between">
                  <h3 className="font-bold text-sm sm:text-base truncate pr-3">{mediaModal.title}</h3>
                  <button type="button" onClick={() => setMediaModal(null)} className="bg-red-600 hover:bg-red-700 text-white px-3 py-1 rounded-xl text-xs font-bold shrink-0">✕ {dict.close}</button>
                </div>
                <div className="p-4 sm:p-6 overflow-y-auto flex-1 bg-parchment dark:bg-nightBg space-y-3">
                  {mediaModal.uploadedFile ? (
                    mediaModal.uploadedFile.mime && mediaModal.uploadedFile.mime.startsWith('image/') ? (
                      <div className="flex flex-col items-center space-y-3">
                        <img src={mediaModal.uploadedFile.dataUrl} alt={mediaModal.title} className="max-h-[65vh] w-auto rounded-2xl border-2 border-amber-400 shadow-xl" />
                        <a href={mediaModal.uploadedFile.dataUrl} download={mediaModal.uploadedFile.name} className="px-4 py-2 rounded-xl bg-emeraldDeep text-white text-xs font-extrabold shadow">
                          ⬇️ Download Photo ({mediaModal.uploadedFile.name})
                        </a>
                      </div>
                    ) : mediaModal.uploadedFile.isText ? (
                      <div className="bg-ivoryCard dark:bg-nightCard p-5 rounded-2xl border border-amber-300 space-y-3">
                        <pre className="text-xs sm:text-sm whitespace-pre-wrap font-sans leading-relaxed">{mediaModal.uploadedFile.dataUrl}</pre>
                        <a
                          href={`data:text/plain;charset=utf-8,${encodeURIComponent(mediaModal.uploadedFile.dataUrl)}`}
                          download={mediaModal.uploadedFile.name}
                          className="inline-block px-4 py-2 rounded-xl bg-emeraldDeep text-white text-xs font-extrabold"
                        >
                          ⬇️ Download Text File
                        </a>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex justify-between items-center bg-ivoryCard dark:bg-nightCard p-3 rounded-xl border border-amber-300/60 text-xs">
                          <span className="truncate font-mono">📎 {mediaModal.uploadedFile.name}</span>
                          <a href={mediaModal.uploadedFile.dataUrl} download={mediaModal.uploadedFile.name} className="px-3.5 py-1.5 rounded-lg bg-emeraldDeep text-white font-bold shrink-0">
                            ⬇️ Download File
                          </a>
                        </div>
                        <iframe src={mediaModal.url} title={mediaModal.title} className="w-full h-[60vh] rounded-2xl border border-amber-300 bg-white" />
                      </div>
                    )
                  ) : mediaModal.ytId ? (
                    <>
                      <div className="aspect-video w-full rounded-2xl overflow-hidden bg-black shadow-xl border border-amber-400/50">
                        <iframe
                          className="w-full h-full"
                          src={`https://www.youtube-nocookie.com/embed/${mediaModal.ytId}?autoplay=1&rel=0`}
                          title={mediaModal.title}
                          frameBorder="0"
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                          allowFullScreen
                        />
                      </div>
                      <div className="flex justify-between items-center bg-ivoryCard dark:bg-nightCard p-3 rounded-xl border border-amber-300/60 text-xs">
                        <span className="truncate font-mono">{mediaModal.url}</span>
                        <a href={`https://www.youtube.com/watch?v=${mediaModal.ytId}`} target="_blank" rel="noopener noreferrer" className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold shrink-0">YouTube Direct ↗</a>
                      </div>
                    </>
                  ) : mediaModal.url && /^https?:\/\//i.test(mediaModal.url) ? (
                    <>
                      <div className="flex justify-between items-center bg-ivoryCard dark:bg-nightCard p-3 rounded-xl border border-amber-300/60 text-xs">
                        <span className="truncate font-mono">{mediaModal.url}</span>
                        <a href={mediaModal.url} target="_blank" rel="noopener noreferrer" className="px-3.5 py-1.5 rounded-lg bg-emeraldDeep text-white font-bold shrink-0">{dict.openHere} ↗</a>
                      </div>
                      <iframe src={mediaModal.url} className="w-full h-[55vh] rounded-2xl border border-amber-300 bg-white" />
                    </>
                  ) : (
                    <div className="bg-ivoryCard dark:bg-nightCard p-5 rounded-2xl border border-amber-300">
                      <div className="rich-text-content text-sm leading-relaxed">{renderRichText(mediaModal.desc || mediaModal.url)}</div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      );
    }

export default IslamicPortalApp;
