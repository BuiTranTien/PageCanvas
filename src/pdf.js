import { getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';

GlobalWorkerOptions.workerSrc = workerUrl;
export { TextLayer };

export function loadPdf(data) {
  return getDocument({
    data,
    isEvalSupported: false,
    wasmUrl: '/pdf-resources/wasm/',
    iccUrl: '/pdf-resources/iccs/',
    cMapUrl: '/pdf-resources/cmaps/',
    standardFontDataUrl: '/pdf-resources/standard_fonts/',
  });
}
