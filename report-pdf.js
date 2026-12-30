function reportPdfNode(node) {
  if (node.nodeType === 3) return node.textContent.trim() ? {text: node.textContent} : null;
  if (node.tagName === 'IMG') {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1400 / Math.max(node.naturalWidth, node.naturalHeight));
    canvas.width = Math.max(1, Math.round(node.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(node.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(node, 0, 0, canvas.width, canvas.height);
    const fit = node.alt === 'Assinatura' ? [200, 90] : node.hasAttribute('data-media') ? [475, 340] : [75, 50];
    return {image: canvas.toDataURL('image/jpeg', 0.85), fit, alignment: 'center', margin: [0, 5]};
  }
  if (node.tagName === 'TABLE') {
    const body = Array.from(node.rows, row => Array.from(row.cells, cell => ({
      text: cell.textContent, bold: cell.tagName === 'TH'
    })));
    return {table: {headerRows: node.tHead?.rows.length || 0, widths: body[0].map(() => '*'), body}, layout: 'lightHorizontalLines', margin: [0, 3, 0, 6]};
  }
  if (/^H[123]$/.test(node.tagName)) return {text: node.textContent, bold: true, color: '#174536', fontSize: node.tagName === 'H1' ? 16 : 12, margin: [0, 8, 0, 3]};
  if (node.tagName === 'BR') return null;
  if (!node.children.length || node.matches('p,.field,.risk-note')) return {text: node.textContent, margin: [0, 2]};
  return {stack: Array.from(node.childNodes, reportPdfNode).filter(Boolean)};
}

function buildReportPdf(doc) {
  return new Promise((resolve, reject) => {
    const stream = pdfMake.createPdf({
      pageSize: 'A4', pageMargins: [40, 36], defaultStyle: {fontSize: 9},
      content: reportPdfNode(doc.body)
    }).getStream();
    const chunks = [];
    stream.on('error', reject);
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => resolve(new Blob(chunks, {type: 'application/pdf'})));
    stream.end();
  });
}
