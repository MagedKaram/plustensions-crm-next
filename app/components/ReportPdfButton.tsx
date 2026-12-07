'use client';

import { useState } from 'react';

import { UI } from './NavIcon';

import { reportMoney, type BtwCurrencySummary } from '@/lib/btw';
import type { ExcludedRow, MonthlyBreakdown, ReportRow, ReportSummary, UndatedRow } from '@/lib/reports';

const EXCLUDED_LABELS: Record<string, string> = {
  voided: 'Voided',
  duplicate: 'Duplicate',
  manual_review: 'Manual review',
  other: 'Other',
};

type Props = {
  reportTitle: string;
  periodLabel: string;
  fileName: string;
  /** One sentence stating which records the totals include. */
  includeNote: string;
  transactions: ReportRow[];
  summary: ReportSummary[];
  monthlyBreakdown: MonthlyBreakdown[];
  btw: BtwCurrencySummary[];
  excluded: ExcludedRow[];
  undated: UndatedRow[];
};

function asText(value: unknown) {
  if (value === null || value === undefined || value === '') {
    return '—';
  }

  return String(value);
}

async function loadLogoDataUrl() {
  try {
    const response = await fetch('/plustensions-logo.png');

    if (!response.ok) {
      return null;
    }

    const blob = await response.blob();

    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;

      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function ReportPdfButton({
  reportTitle,
  periodLabel,
  fileName,
  includeNote,
  transactions,
  summary,
  monthlyBreakdown,
  btw,
  excluded,
  undated,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function downloadPdf() {
    try {
      setLoading(true);
      setError(null);

      const [{ jsPDF }, autoTableModule] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);

      const autoTable = autoTableModule.default;

      const doc = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: 'a4',
      });

      const logo = await loadLogoDataUrl();

      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();

      // Aubergine accent of the CRM (--accent #6a3d82); neutrals and amber match app/globals.css.
      const brandColor: [number, number, number] = [106, 61, 130];
      const darkText: [number, number, number] = [35, 35, 35];
      const mutedText: [number, number, number] = [110, 110, 110];
      const warnText: [number, number, number] = [143, 90, 0];
      const lightFill: [number, number, number] = [246, 245, 248];
      const borderColor: [number, number, number] = [228, 226, 233];

      const tableStyles = {
        theme: 'grid' as const,
        margin: { left: 12, right: 12 },
        styles: {
          fontSize: 8.5,
          cellPadding: 2.7,
          textColor: darkText,
          lineColor: borderColor,
          lineWidth: 0.1,
          valign: 'middle' as const,
        },
        headStyles: {
          fillColor: brandColor,
          textColor: [255, 255, 255] as [number, number, number],
          fontStyle: 'bold' as const,
          halign: 'center' as const,
        },
        alternateRowStyles: {
          fillColor: [252, 252, 252] as [number, number, number],
        },
      };

      function lastY(fallback: number) {
        return (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? fallback;
      }

      /** Section title at y; starts a new page (with header) when too close to the bottom. */
      function sectionTitle(title: string, y: number) {
        let top = y;
        if (top > pageHeight - 40) {
          doc.addPage();
          drawHeader();
          top = 42;
        }
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(12);
        doc.setTextColor(...darkText);
        doc.text(title, 12, top);
        return top + 4;
      }

      function drawHeader() {
        doc.setFillColor(...lightFill);
        doc.roundedRect(10, 8, pageWidth - 20, 24, 4, 4, 'F');

        if (logo) {
          try {
            doc.addImage(logo, 'PNG', 14, 11, 14, 14);
          } catch {
            // keep going if image fails
          }
        }

        doc.setTextColor(...darkText);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(18);
        doc.text('PlusTensions', 32, 16);

        doc.setFontSize(12);
        doc.text(reportTitle, 32, 23);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        doc.setTextColor(...mutedText);
        doc.text(periodLabel, 32, 28);

        doc.setTextColor(...mutedText);
        doc.setFontSize(8);
        doc.text(`Generated: ${new Date().toLocaleString('en-GB')}`, pageWidth - 14, 16, { align: 'right' });
      }

      function drawFooter() {
        const pageCount = doc.getNumberOfPages();

        for (let i = 1; i <= pageCount; i += 1) {
          doc.setPage(i);
          doc.setDrawColor(...borderColor);
          doc.line(10, pageHeight - 10, pageWidth - 10, pageHeight - 10);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(8);
          doc.setTextColor(...mutedText);
          doc.text('PlusTensions CRM', 12, pageHeight - 6);
          doc.text(`Page ${i} of ${pageCount}`, pageWidth - 12, pageHeight - 6, {
            align: 'right',
          });
        }
      }

      drawHeader();

      // What the totals include.
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(...mutedText);
      doc.text(`Included: ${includeNote}`, 12, 39);

      let y = sectionTitle('Summary', 46);

      autoTable(doc, {
        ...tableStyles,
        startY: y,
        head: [['Currency', 'Invoices', 'Subtotal', 'VAT', 'Shipping', 'Discount', 'Total']],
        body: summary.map((row) => [
          row.currency || '—',
          row.invoice_count || '0',
          reportMoney(row.subtotal, row.currency),
          reportMoney(row.vat, row.currency),
          reportMoney(row.shipping, row.currency),
          reportMoney(row.discount, row.currency),
          reportMoney(row.total, row.currency),
        ]),
        columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
      });

      // BTW per rate.
      if (btw.length) {
        y = sectionTitle('VAT (BTW) per rate', lastY(y) + 10);
        const body: string[][] = [];
        for (const cur of btw) {
          for (const row of cur.rows) {
            body.push([cur.currency, row.label, String(row.count), reportMoney(row.base, cur.currency), reportMoney(row.vat, cur.currency)]);
          }
          body.push([cur.currency, 'Total', '', reportMoney(cur.totalBase, cur.currency), reportMoney(cur.totalVat, cur.currency)]);
          if (cur.difference !== 0) {
            body.push([
              cur.currency,
              'Difference to period VAT total',
              '',
              '',
              reportMoney(cur.difference, cur.currency),
            ]);
          }
        }
        autoTable(doc, {
          ...tableStyles,
          startY: y,
          head: [['Currency', 'Rate', 'Records', 'Base (excl. VAT)', 'VAT']],
          body,
          columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' } },
          didParseCell(data) {
            const label = String(data.row.raw && (data.row.raw as string[])[1]);
            if (data.section === 'body' && (label === 'Total' || label.startsWith('Difference'))) {
              data.cell.styles.fontStyle = 'bold';
            }
            if (data.section === 'body' && label.startsWith('Difference')) {
              data.cell.styles.textColor = warnText;
            }
          },
        });
      }

      // Not included / needs a date.
      if (excluded.length || undated.length) {
        y = sectionTitle('Not in these totals', lastY(y) + 10);
        const body: string[][] = [
          ...excluded.map((row) => [
            EXCLUDED_LABELS[row.reason] || row.reason,
            row.currency,
            row.count,
            reportMoney(row.total, row.currency),
          ]),
          ...undated.map((row) => [
            'No invoice date (cannot be placed in a period)',
            row.currency,
            row.count,
            reportMoney(row.total, row.currency),
          ]),
        ];
        autoTable(doc, {
          ...tableStyles,
          startY: y,
          head: [['Reason', 'Currency', 'Records', 'Total']],
          body,
          columnStyles: { 3: { halign: 'right' } },
        });
      }

      if (monthlyBreakdown.length) {
        y = sectionTitle('Monthly Breakdown', lastY(y) + 10);

        autoTable(doc, {
          ...tableStyles,
          startY: y,
          head: [['Month', 'Currency', 'Invoices', 'Subtotal', 'VAT', 'Total']],
          body: monthlyBreakdown.map((row) => [
            row.month,
            row.currency,
            row.invoice_count,
            reportMoney(row.subtotal, row.currency),
            reportMoney(row.vat, row.currency),
            reportMoney(row.total, row.currency),
          ]),
          columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
        });
      }

      doc.addPage();
      drawHeader();

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.setTextColor(...darkText);
      doc.text('Transactions', 12, 42);

      const rows = transactions.map((row) => ({
        date: asText(row.invoice_date),
        company: asText(row.company_name),
        invoice: asText(row.invoice_number),
        vat: asText(row.vat_number),
        currency: asText(row.currency),
        subtotal: reportMoney(row.subtotal_excl_vat, row.currency),
        vatAmount: reportMoney(row.vat_amount, row.currency),
        total: reportMoney(row.total_amount, row.currency),
        status: row.is_duplicate && row.status !== 'duplicate' ? `${asText(row.status)} (duplicate)` : asText(row.status),
        file: row.google_drive_url ? 'Open' : '—',
        fileUrl: row.google_drive_url || '',
      }));

      autoTable(doc, {
        startY: 46,
        head: [['Date', 'Company', 'Invoice #', 'VAT #', 'Currency', 'Subtotal', 'VAT', 'Total', 'Status', 'File']],
        body: rows.map((row) => [
          row.date,
          row.company,
          row.invoice,
          row.vat,
          row.currency,
          row.subtotal,
          row.vatAmount,
          row.total,
          row.status,
          row.file,
        ]),
        theme: 'grid',
        margin: { left: 8, right: 8 },
        styles: {
          fontSize: 8,
          cellPadding: 2.2,
          textColor: darkText,
          lineColor: borderColor,
          lineWidth: 0.1,
          valign: 'middle',
          overflow: 'linebreak',
        },
        headStyles: {
          fillColor: brandColor,
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          halign: 'center',
          fontSize: 8.5,
        },
        bodyStyles: {
          fillColor: [255, 255, 255],
        },
        alternateRowStyles: {
          fillColor: [252, 252, 252],
        },
        columnStyles: {
          0: { cellWidth: 22, halign: 'center' }, // Date
          1: { cellWidth: 42 }, // Company
          2: { cellWidth: 26, halign: 'center' }, // Invoice #
          3: { cellWidth: 30, halign: 'center' }, // VAT #
          4: { cellWidth: 15, halign: 'center' }, // Currency
          5: { cellWidth: 26, halign: 'right' }, // Subtotal
          6: { cellWidth: 23, halign: 'right' }, // VAT
          7: { cellWidth: 26, halign: 'right' }, // Total
          8: { cellWidth: 26, halign: 'center' }, // Status
          9: { cellWidth: 12, halign: 'center' }, // File
        },
        didParseCell(data) {
          if (data.section === 'body' && data.column.index === 9) {
            const row = rows[data.row.index];
            if (row.fileUrl) {
              data.cell.styles.textColor = brandColor;
              data.cell.styles.fontStyle = 'bold';
            }
          }

          if (data.section === 'body' && data.column.index === 7) {
            data.cell.styles.fontStyle = 'bold';
          }
        },
        didDrawCell(data) {
          if (data.section === 'body' && data.column.index === 9) {
            const row = rows[data.row.index];

            if (row.fileUrl) {
              doc.link(data.cell.x, data.cell.y, data.cell.width, data.cell.height, { url: row.fileUrl });
            }
          }
        },
      });

      drawFooter();
      doc.save(`${fileName}.pdf`);
    } catch (err) {
      console.error(err);
      setError('Could not generate the PDF report. Try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button type="button" className="btn ghost" onClick={downloadPdf} disabled={loading} aria-busy={loading}>
        {UI.download}
        {loading ? 'Making PDF…' : 'Download PDF'}
      </button>
      {error ? (
        <span role="alert" className="form-error" style={{ margin: 0, padding: '6px 10px' }}>
          {error}
        </span>
      ) : null}
    </>
  );
}
