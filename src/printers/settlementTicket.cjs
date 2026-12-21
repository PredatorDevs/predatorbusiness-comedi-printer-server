/*
  Tickets de corte X y Z. Recibe el resultado de shiftcutXSettlementData / shiftcutZSettlementData del API:
    [0] encabezado, [1] tickets, [2] facturas, [3] créditos fiscales
    X: [4] contado por método, [5] gastos, [6] abonos de CxC, [7] exportación, [8] documentos informativos,
       [9] devoluciones por notas de crédito, [10] abonos anulados de turnos ya cerrados
    Z: [4] abonos de CxC, [5] exportación, [6] documentos informativos, [7] devoluciones por notas de crédito,
       [8] abonos anulados de turnos ya cerrados
  Con una BD sin las fases 5, 6 u 8, en esas posiciones llega un objeto (no un arreglo) o nada: la sección no se imprime.
*/
const SEPARATOR = '-----------------------------------------';
const OPEN_TIMEOUT_MS = 15000;

const toNumber = (value) => Number(value) || 0;
const money = (value) => toNumber(value).toFixed(2);
const integer = (value) => toNumber(value).toFixed(0);

function settlementLines(settlementData, { type, isPreliminar }) {
  const header = settlementData[0][0];
  const documents = [1, 2, 3].map((index) => settlementData[index][0]);
  const extra = (offset) => settlementData[(type === 'X' ? 6 : 4) + offset];
  const payments = extra(0);
  const exports = Array.isArray(extra(1)) ? extra(1).filter((doc) => toNumber(doc.numberOfTransactions) > 0) : [];
  const otherDocuments = Array.isArray(extra(2)) ? extra(2) : [];
  const creditNotes = otherDocuments.filter((doc) => Number(doc.documentTypeId) === 4);
  const informative = otherDocuments.filter((doc) => Number(doc.documentTypeId) !== 4);
  const refunds = Array.isArray(extra(3)) ? extra(3) : [];
  const voidedPayments = Array.isArray(extra(4)) ? extra(4) : [];
  const sales = [...documents, ...exports];
  const preliminar = Number(isPreliminar) === 1 ? '*** === > PRELIMINAR AL CORTE <=== ***' : '';

  const lines = [];
  const text = (value) => lines.push({ text: String(value ?? '') });
  const row = (label, value, labelWidth = 0.50) => lines.push({
    label: String(label ?? ''), value: String(value ?? ''), labelWidth
  });
  const head = (label, value) => row(label, value, 0.25);

  text('');
  text(header.locationOwnerName);
  text(header.locationOwnerTradename);
  text(header.locationOwnerActivityDescription);
  head('NIT', header.locationOwnerNit);
  head('NRC', header.locationOwnerNrc);
  head('Caja', header.cashierName);
  if (type === 'X') {
    head('Turno', header.shiftcutNumber);
    head('Fecha', header.shiftcutDatetimeFormatted);
    head('Apertura', header.openedByFullname);
    head('Cierra', header.closedByFullname);
  } else {
    head('Turnos', `${header.prevShiftcutNumber ?? ''} - ${header.lastShiftcutNumber ?? ''}`);
    head('Fecha', header.shiftcutDate);
  }
  text('');
  text(`TICKET ${type}`);
  text(preliminar);

  for (const doc of documents) {
    text(SEPARATOR);
    row(doc.label, '');
    row('Venta Gravada:', money(doc.taxableTotal));
    row('Venta Exenta:', money(doc.noTaxableTotal));
    row('Venta No Sujeta:', money(doc.noSubjectTotal));
    row('Total:', money(doc.total));
  }

  for (const doc of exports) {
    text(SEPARATOR);
    row(doc.label, '');
    row('Total:', money(doc.total));
  }

  const sum = (list, key) => list.reduce((acc, item) => acc + toNumber(item[key]), 0);

  text(SEPARATOR);
  row('TOTAL VENTAS', money(sum(sales, 'total')));
  if (creditNotes.length > 0) {
    row(`(-) Notas de credito (${integer(sum(creditNotes, 'numberOfTransactions'))})`, money(sum(creditNotes, 'total')), 0.70);
    row('VENTA NETA', money(sum(sales, 'total') - sum(creditNotes, 'total')));
  }
  text(SEPARATOR);
  row('TRANSACCIONES', integer(sum(sales, 'numberOfTransactions')));

  for (const doc of sales) {
    text(SEPARATOR);
    row(doc.label, integer(doc.numberOfTransactions));
    row('Inicial', integer(doc.initialDocNumber));
    row('Final', integer(doc.finalDocNumber));
  }

  if (Array.isArray(payments)) {
    text(SEPARATOR);
    text('ABONOS DE CXC (NO SON VENTAS)');
    for (const payment of payments) {
      row(Number(payment.isCash) === 1 ? payment.label : `${payment.label} (info.)`, money(payment.total));
    }
    row('TOTAL ABONOS', money(sum(payments, 'total')));
    row('Abonos en efectivo', money(sum(payments.filter(({ isCash }) => Number(isCash) === 1), 'total')));
  }

  if (refunds.length > 0) {
    text(SEPARATOR);
    text('DEVOLUCIONES POR NOTAS DE CREDITO');
    for (const refund of refunds) {
      row(Number(refund.isCash) === 1 ? refund.label : `${refund.label} (info.)`, money(refund.total));
    }
    row('TOTAL DEVOLUCIONES', money(sum(refunds, 'total')));
  }

  if (voidedPayments.length > 0) {
    text(SEPARATOR);
    text('ABONOS ANULADOS (TURNOS ANTERIORES)');
    for (const voided of voidedPayments) {
      row(Number(voided.isCash) === 1 ? voided.label : `${voided.label} (info.)`, money(voided.total), 0.70);
    }
    row('TOTAL ANULADOS', money(sum(voidedPayments, 'total')));
  }

  if (informative.length > 0) {
    text(SEPARATOR);
    text('OTROS DOCUMENTOS (INFORMATIVO)');
    for (const doc of informative) {
      row(`${doc.label} (${integer(doc.numberOfTransactions)})`, money(doc.total));
    }
  }

  text(preliminar);
  return lines;
}

/*
  Imprime y responde una sola vez. Si la impresora no abre o no contesta en OPEN_TIMEOUT_MS, responde 500:
  antes la petición quedaba sin respuesta.
*/
function printSettlement({ device, printer, settlementData, type, isPreliminar, res, timeoutMs = OPEN_TIMEOUT_MS }) {
  // Se arma antes de abrir la impresora: si faltan datos, no sale un ticket a medias.
  const lines = settlementLines(settlementData, { type, isPreliminar });
  let finished = false;

  const finish = (error) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (error) {
      console.log(error);
      res.status(500).json({ status: 500, message: 'Printer not available!', errorContent: { message: error.message || String(error) } });
    } else {
      res.json({ data: 'Print success' });
    }
  };

  const timer = setTimeout(() => finish(new Error('La impresora no respondió a tiempo')), timeoutMs);

  device.open((openError) => {
    if (finished) return;
    if (openError) {
      finish(openError);
      return;
    }

    try {
      printer.font('A').align('CT').style('NORMAL').size(0, 0);
      for (const line of lines) {
        if (line.text !== undefined) printer.text(line.text);
        else printer.tableCustom([
          { text: line.label, align: 'LEFT', width: line.labelWidth },
          { text: line.value, align: line.labelWidth === 0.25 ? 'LEFT' : 'RIGHT', width: 1 - line.labelWidth }
        ]);
      }
      printer.feed(type === 'X' ? 1 : 2).cut().close((closeError) => finish(closeError));
    } catch (error) {
      finish(error);
    }
  });
}

module.exports = { settlementLines, printSettlement };
