/** One saved readArtifact page. Summary code shares this budget and does not import the Node reader. */
export const savedPageCodePoints = 4000;
export const savedPageCursor = /^[a-f0-9]{64}:[1-9][0-9]{0,14}$/;

export const codePointLength = (text: string) => Array.from(text).length;
