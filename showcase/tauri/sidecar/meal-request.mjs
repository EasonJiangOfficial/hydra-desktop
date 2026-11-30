// Shared with the Linux worker. Old Web peers cannot negotiate their meal capability.
const meal = "(breakfast|lunch|dinner|snacks?)";
export const mealMonths = "january february march april may june july august september october november december".split(" ");
const date = `(today|yesterday|(?:on )?(?:\\d{4}-\\d{2}-\\d{2}|(?:${mealMonths.join("|")}) \\d{1,2}(?:,? \\d{4})?))`;
const request = "(?:(?:can|could|would) you )?(?:please )?";
const referent = "(?:it|that|those|this)";
const target = "(?:hydra(?: fitness)?|fitness|(?:my )?(?:food|meal|nutrition) log)";
const write = `(?:(?:log|record|track) ${referent}(?: (?:in|to|into) ${target})?|(?:put|add|save) ${referent} (?:in|to|into) ${target})`;
const end = "[.!?]*$";
const legacy = /^(?:(?:can|could) you )?(?:please )?(add|log|record) (.+?) (?:to|for|under|in) (?:my )?(breakfast|lunch|dinner|snacks?)( log)?(?: (today))?[.!?]?$/u;
const direct = new RegExp(`^${request}(add|log|record|track) (.+?) (?:to|for|under|in|at) (?:my )?${meal}( log)?(?: ${date})?${end}`, "u");
const mealFirst = new RegExp(`^for (?:my )?${meal}(?: ${date})?,? i (?:had|ate|drank) (.+?)[.!;,] ${request}${write}${end}`, "u");
const foodFirst = new RegExp(`^i (?:had|ate|drank) (.+?) (?:at|for|with) (?:my )?${meal}(?: ${date})?[.!;,] ${request}${write}${end}`, "u");
const broad = new RegExp(`^${request}(?:log|record|track|add|put|save) .+? (?:in|to|into) (?:my )?(?:food|meal|nutrition) log${end}`, "u");

const words = (text) => text.normalize("NFKC").replace(/\p{Cf}/gu, "")
  .replace(/[\u2018\u2019\u201b\u02bc\u0060\u00b4\u2032]/g, "'")
  .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, "-")
  .replace(/\s+/g, " ").trim().toLowerCase();

export function legacyMealRequest(text) {
  return legacy.exec(words(text));
}

export function matchMealRequest(text) {
  const line = words(text);
  const named = direct.exec(line);
  if (named && (named[1] !== "add" || named[4])) return { food: named[2], meal: named[3], day: named[5] };
  const firstMeal = mealFirst.exec(line);
  if (firstMeal) return { food: firstMeal[3], meal: firstMeal[1], day: firstMeal[2] };
  const firstFood = foodFirst.exec(line);
  if (firstFood) return { food: firstFood[1], meal: firstFood[2], day: firstFood[3] };
  return null;
}

// Recognition of an attempted mutation gates the reply. It does not authorize a write.
export function attemptsMealWrite(text) {
  return !!matchMealRequest(text) || broad.test(words(text));
}

export const MEAL_NOT_SAVED = "Hydra did not save the meal entry. Specify the food, serving count, meal, and date to try again.";
export const MEAL_UNAVAILABLE = "Meal logging is unavailable in this version of Hydra. No meal entry was saved.";
