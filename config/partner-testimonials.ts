/**
 * What partners say about working with Cencori, shown on /partners.
 * Only real, approved quotes go here: the person has agreed to be quoted
 * with this name, role and company.
 */
export type PartnerTestimonial = {
    quote: string;
    name: string;
    role: string;
    company: string;
    /** Optional headshot or company mark, e.g. "/partners/people/jane.jpg". */
    avatar?: string;
};

export const partnerTestimonials: PartnerTestimonial[] = [];
