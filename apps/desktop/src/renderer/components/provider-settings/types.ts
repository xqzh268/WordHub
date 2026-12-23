import type { CommandPayloads, CommandResults } from "@wordhub/contracts";

export type ContextSource = NonNullable<
  CommandPayloads["settings.setModelContext"]["source"]
>;
export type ContextDetection = CommandResults["settings.detectContextWindow"];
export type DetectTarget = Omit<
  CommandPayloads["settings.detectContextWindow"],
  "model"
>;
export type ProviderList = CommandResults["settings.providers"];
export type ProviderItem = ProviderList["providers"][number];
export type ProviderPresetItem = ProviderList["presets"][number];
export type ProviderModelItem = ProviderItem["models"][number];
export type RemoteModel =
  CommandResults["settings.fetchModels"]["models"][number];
export type CustomInput = NonNullable<
  CommandPayloads["settings.addProvider"]["custom"]
>;
