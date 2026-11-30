const EventPipeline = (() => {
  const stages = ['Inquiry', 'Quotation Sent', 'Pending Confirmation', 'Reserved', 'Confirmed', 'Ongoing Preparation', 'Completed', 'Cancelled', 'Archived'];
  const inquiryStages = new Map([['New', 'Inquiry'], ['Quoted', 'Quotation Sent']]);
  const quotationStages = new Map([['Draft', 'Inquiry'], ['Sent', 'Quotation Sent'], ['Accepted', 'Pending Confirmation']]);

  function rows({ inquiries, quotations, bookings }) {
    const bookedQuoteIds = new Set(bookings.map((booking) => booking.quoteRef).filter(Boolean));
    const quoteIds = new Set(quotations.map((quote) => quote.id));
    const quotedInquiryIds = new Set(quotations.map((quote) => quote.inquiryId).filter((id) => id != null));

    const events = bookings.filter((booking) => stages.includes(booking.status))
      .map(({ status, eventDate }) => ({ status, eventDate }));

    for (const quote of quotations) {
      const status = quotationStages.get(quote.status);
      if (status && !bookedQuoteIds.has(quote.id)) {
        events.push({ status, eventDate: quote.eventDate });
      }
    }

    for (const inquiry of inquiries) {
      const status = inquiryStages.get(inquiry.status);
      if (status && !quotedInquiryIds.has(inquiry.id) && !quoteIds.has(inquiry.quoteRef) && !bookedQuoteIds.has(inquiry.quoteRef)) {
        events.push({ status, eventDate: inquiry.date });
      }
    }
    return events;
  }

  return { stages, rows };
})();

if (typeof module !== 'undefined') module.exports = EventPipeline;
