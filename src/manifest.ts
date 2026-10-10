export const manifest = {
  id: "org.rojadirecta.stremio",
  version: "1.0.0",
  name: "Rojadirecta",
  description: "Watch live sports streams from rojadirecta.eu",
  resources: ["stream", "catalog", "meta"],
  types: ["tv"],
  catalogs: [
    {
      type: "tv",
      id: "rojadirecta_live",
      name: "Live Sports",
      extra: [
        {
          name: "sport",
          isRequired: false,
          options: [
            "Football",
            "Basketball",
            "Tennis",
            "Cycling",
            "American football",
            "Motorsport",
            "Other",
          ],
        },
        { name: "search", isRequired: false },
      ],
    },
  ],
  idPrefixes: ["rj:"],
  contactEmail: "",
  logo: "https://www.rojadirecta.eu/static/roja.jpg",
  background: "https://www.rojadirecta.eu/static/logo.gif",
};
