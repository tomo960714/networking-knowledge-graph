/** The meeting preparation page of a person (nested under People: no own navigation item). */
export const prepareHref = (personId: string) => `/people/${encodeURIComponent(personId)}/prepare`;

/** The person in the People section (a fixed link, not browser history). */
export const personHref = (personId: string) => `/people?selected=${encodeURIComponent(personId)}`;
