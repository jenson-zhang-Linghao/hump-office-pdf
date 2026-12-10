import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export async function demo() {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.07, 0.16, 0.14);
  const green = rgb(0.12, 0.35, 0.28);
  const muted = rgb(0.29, 0.37, 0.34);
  const mint = rgb(0.90, 0.94, 0.89);
  const sand = rgb(0.98, 0.97, 0.94);
  const line = rgb(0.83, 0.87, 0.83);

  const title = ['Studio project brief', 'Project milestones', 'Review & approval'];
  const subtitle = ['A shared direction for the Fieldwork identity', 'From discovery to final handoff', 'Complete the fields below to record the review'];
  const pages = title.map((heading, index) => {
    const page = pdf.addPage([595.28, 841.89]);
    const text = (value: string, x: number, top: number, size = 12, emph = false, color = ink) =>
      page.drawText(value, { x, y: 842 - top - size, size, font: emph ? bold : regular, color, lineHeight: size * 1.55 });
    const box = (x: number, top: number, width: number, height: number, color = mint) =>
      page.drawRectangle({ x, y: 842 - top - height, width, height, color });
    const rule = (top: number) => box(52, top, 491, 1, line);
    box(0, 0, 595.28, 8, green);
    text('FIELDWORK  /  DESIGN STUDIO', 52, 51, 10, true, green);
    text(`0${index + 1}   /   03`, 498, 51, 9, true, green);
    rule(79);
    text(heading, 52, 110, 39, true);
    text(subtitle[index], 53, 167, 14, false, muted);
    rule(773);
    text('FIELDWORK STUDIO', 52, 787, 9, true, green);
    text('DECEMBER 2026', 464, 787, 9, false, muted);

    if (index === 0) {
      box(52, 225, 491, 130);
      text('THE BRIEF', 72, 247, 10, true, green);
      text('Make Fieldwork feel unmistakable.', 72, 270, 23, true);
      text('Refresh the studio identity and develop a visual system that works', 73, 311, 11, false, muted);
      text('across proposals, project reports, and the digital portfolio.', 73, 328, 11, false, muted);
      text('Project overview', 52, 400, 21, true);
      text('This project brings the studio’s research and design practice into', 53, 436, 12, false, muted);
      text('a single, coherent identity. The system should make every client', 53, 456, 12, false, muted);
      text('touchpoint feel considered, clear, and easy to navigate.', 53, 476, 12, false, muted);
      rule(530);
      text('SCOPE', 53, 551, 10, true, green);
      text('DELIVERABLES', 307, 551, 10, true, green);
      ['Brand identity', 'Editorial templates', 'Digital guidelines'].forEach((item, i) => text(item, 53, 580 + i * 24, 12));
      ['Identity toolkit', 'Sample document set', 'Asset library'].forEach((item, i) => text(item, 307, 580 + i * 24, 12));
      rule(668);
      text('PROJECT OWNER', 53, 688, 9, true, green);
      text('Alex Morgan', 53, 708, 12);
      text('REVIEW DATE', 307, 688, 9, true, green);
      text('18 December 2026', 307, 708, 12);
    } else if (index === 1) {
      [['Discovery', 'Interview the team and audit the current materials.'], ['Direction', 'Review two visual routes and select one for refinement.'], ['Development', 'Build the core identity and test the document templates.'], ['Handoff', 'Deliver the approved assets and usage guidelines.']].forEach(([name, description], i) => {
        const top = 224 + i * 116;
        box(52, top, 491, 92, i % 2 ? sand : mint);
        text('0' + (i + 1), 73, top + 21, 20, true, green);
        text(name, 133, top + 20, 19, true);
        text(description, 134, top + 52, 11, false, muted);
      });
    } else {
      const form = pdf.getForm();
      text('Reviewed by', 53, 225, 12, true);
      text('Review notes', 53, 329, 12, true);
      text('Approved for handoff', 78, 539, 12, true);
      const reviewer = form.createTextField('Reviewed by');
      reviewer.addToPage(page, { x: 53, y: 842 - 292, width: 488, height: 34, borderColor: line, backgroundColor: sand });
      reviewer.setFontSize(12);
      const notes = form.createTextField('Review notes');
      notes.enableMultiline();
      notes.addToPage(page, { x: 53, y: 842 - 497, width: 488, height: 140, borderColor: line, backgroundColor: sand });
      notes.setFontSize(12);
      const approved = form.createCheckBox('Approved for handoff');
      approved.addToPage(page, { x: 53, y: 842 - 554, width: 15, height: 15, borderColor: line });
    }
    return page;
  });
  pdf.setTitle('Studio project brief');
  pdf.setCreator('OwlOffice PDF');
  return pdf.save();
}
