/** The Use page and the usability panel are off unless PRISM_USE=1. Read at runtime (not at build), so one deployment can switch it with its environment. */
export const prismUseOn = () => process.env.PRISM_USE === "1";
