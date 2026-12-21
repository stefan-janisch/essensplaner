/** 🔍 Bildersuche im Rezeptformular — server: server/imageSearch.js, GET /api/image-search. */

export interface ImageSearchResult {
  /** Original image (downloaded by the server when picked). */
  image: string;
  /** Search engine thumbnail (https) shown in the grid. */
  thumbnail: string;
  width: number | null;
  height: number | null;
  title: string;
  pageUrl: string | null;
  site: string | null;
}

export const IMAGE_SEARCH_MAX_QUERY = 120;

/**
 * The search term a recipe name starts with: brackets become plain words („Eintropf (Suppeneinlage)“
 * → „Eintropf Suppeneinlage“), a variant after a dash is dropped („Rindsuppe – Wochenendvariante“
 * → „Rindsuppe“), so the engine looks for the dish rather than the wording of this one recipe.
 */
export function imageSearchQuery(recipeName: string): string {
  return recipeName
    .split(/\s+[–—]\s+|\s+-\s+/)[0]
    .replace(/[()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, IMAGE_SEARCH_MAX_QUERY);
}
