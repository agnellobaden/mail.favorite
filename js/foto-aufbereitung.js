// Bereitet Fotos/Screenshots für die Texterkennung (tesseract.js) auf -
// auch wenn sie dunkel sind, einen Schatten haben oder im Dark Mode
// aufgenommen wurden. Wird von buchungen-uebersicht.html (Foto-Import) genutzt.
//
//   prepareOcrVariants(imageElement, maxSide) -> [{ name, canvas }]
//     "normal":   Graustufen, Dark Mode umgedreht, Kontrast auf die
//                 tatsächlichen Hell-/Dunkelwerte gestreckt
//     "schatten": zusätzlich jede Stelle relativ zu ihrer Umgebung
//                 aufgehellt (gleicht Schatten und ungleichmäßiges Licht aus)
(function (root) {
    'use strict';

    function percentile(hist, total, p) {
        const target = total * p;
        let sum = 0;
        for (let v = 0; v < 256; v++) {
            sum += hist[v];
            if (sum >= target) return v;
        }
        return 255;
    }

    function stretch(gray, lowP, highP) {
        const hist = new Uint32Array(256);
        for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
        const lo = percentile(hist, gray.length, lowP);
        const hi = percentile(hist, gray.length, highP);
        const range = Math.max(1, hi - lo);
        const out = new Uint8ClampedArray(gray.length);
        for (let i = 0; i < gray.length; i++) out[i] = ((gray[i] - lo) * 255) / range;
        return out;
    }

    // Helle Schrift auf dunklem Grund (Dark Mode)? Die Schrift ist immer die
    // Minderheit der Pixel, die deutlich vom Hintergrund abweicht.
    function isDarkMode(gray) {
        const hist = new Uint32Array(256);
        for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
        const median = percentile(hist, gray.length, 0.5);
        let darker = 0, lighter = 0;
        for (let i = 0; i < gray.length; i++) {
            if (gray[i] < median - 40) darker++;
            else if (gray[i] > median + 40) lighter++;
        }
        return median < 128 && lighter > darker * 1.5;
    }

    // Jede Stelle durch den Mittelwert ihrer Umgebung teilen: Papier wird
    // überall gleich hell, egal ob im Schatten oder im Licht.
    function flattenLight(gray, w, h) {
        const win = Math.max(15, Math.round(Math.max(w, h) / 25)) | 1;
        const half = win >> 1;
        const integral = new Float64Array((w + 1) * (h + 1));
        for (let y = 0; y < h; y++) {
            let rowSum = 0;
            for (let x = 0; x < w; x++) {
                rowSum += gray[y * w + x];
                integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + rowSum;
            }
        }
        const out = new Uint8ClampedArray(gray.length);
        const meanHist = new Uint32Array(256);
        for (let y = 0; y < h; y++) {
            const y0 = Math.max(0, y - half), y1 = Math.min(h, y + half + 1);
            for (let x = 0; x < w; x++) {
                const x0 = Math.max(0, x - half), x1 = Math.min(w, x + half + 1);
                const sum = integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
                const mean = sum / ((x1 - x0) * (y1 - y0));
                meanHist[Math.min(255, Math.round(mean))]++;
                out[y * w + x] = (gray[y * w + x] / Math.max(8, mean)) * 235;
            }
        }
        // Ungleichmäßiges Licht: Umgebungshelligkeit schwankt stark übers Bild
        out.uneven = percentile(meanHist, gray.length, 0.95) - percentile(meanHist, gray.length, 0.05) > 60;
        return out;
    }

    // Bildrauschen (dunkle Handyfotos) entfernen: 3x3-Median, Kanten bleiben scharf.
    // Gibt außerdem an, wie verrauscht das Bild war.
    function denoise(gray, w, h) {
        const out = new Uint8ClampedArray(gray.length);
        const win = new Uint8Array(9);
        let noisy = 0;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let k = 0;
                for (let dy = -1; dy <= 1; dy++) {
                    const yy = Math.min(h - 1, Math.max(0, y + dy));
                    for (let dx = -1; dx <= 1; dx++) {
                        const xx = Math.min(w - 1, Math.max(0, x + dx));
                        win[k++] = gray[yy * w + xx];
                    }
                }
                win.sort();
                const v = win[4];
                out[y * w + x] = v;
                if (Math.abs(gray[y * w + x] - v) > 15) noisy++;
            }
        }
        out.noisy = noisy / gray.length > 0.02;
        return out;
    }

    function grayToCanvas(gray, w, h) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        const pic = ctx.createImageData(w, h);
        for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
            pic.data[j] = pic.data[j + 1] = pic.data[j + 2] = gray[i];
            pic.data[j + 3] = 255;
        }
        ctx.putImageData(pic, 0, 0);
        return canvas;
    }

    function prepareOcrVariants(img, maxSide) {
        const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
        const longest = Math.max(iw, ih);
        // zu große Fotos verkleinern, kleine Screenshots vergrößern (kleine Schrift)
        const scale = longest > maxSide ? maxSide / longest : longest < 1400 ? Math.min(2, 1600 / longest) : 1;
        const w = Math.round(iw * scale), h = Math.round(ih * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        const px = ctx.getImageData(0, 0, w, h).data;

        let gray = new Uint8ClampedArray(w * h);
        for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
        if (isDarkMode(gray)) for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];

        const normal = stretch(gray, 0.01, 0.99);
        // Papier ist der Großteil des Bildes -> ab dem 60. Prozentwert reines Weiß
        // Rauschen wird erst nach dem Aufhellen sichtbar -> am gestreckten Bild messen
        const clean = denoise(normal, w, h);
        const flat = flattenLight(clean, w, h);
        const shadowFree = stretch(flat, 0.01, 0.6);
        const variants = [
            { name: 'normal', canvas: grayToCanvas(clean.noisy ? stretch(clean, 0.01, 0.99) : normal, w, h) },
            { name: 'schatten', canvas: grayToCanvas(shadowFree, w, h) }
        ];
        variants.uneven = flat.uneven || clean.noisy; // dann immer beide Fassungen lesen
        return variants;
    }

    root.prepareOcrVariants = prepareOcrVariants;
})(window);
