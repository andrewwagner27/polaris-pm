// toLocaleDateString / toLocaleTimeString / toLocaleString build a new Intl formatter on every call, which is slow
// (worst on iPhones): the management Maintenance list alone makes over 200 of these calls each time it opens, freezing
// the page while it does. This reuses one formatter per locale + options. Output is identical; anything unusual
// (no options, dateStyle, an invalid date) goes to the original method.
const cache = new Map();

function formatter(Type, locale, options) {
  const key = `${Type.name}|${locale}|${JSON.stringify(options)}`;
  let f = cache.get(key);
  if (!f) { f = new Type(locale, options); cache.set(key, f); }
  return f;
}

// The original methods add default fields when none of theirs are requested, so only these cases are the same as format().
const asks = (options, fields) => !!options && !options.dateStyle && !options.timeStyle && fields.some((k) => options[k] !== undefined);

export function installFastIntl() {
  if (Date.prototype.toLocaleDateString.fast) return;
  const DATE = ["weekday", "year", "month", "day"], TIME = ["hour", "minute", "second"];
  const wrap = (proto, name, Type, canReuse) => {
    const original = proto[name];
    const replacement = function (locale, options) {
      const plainLocale = locale === undefined || typeof locale === "string";
      return plainLocale && canReuse(this, options) ? formatter(Type, locale, options).format(this) : original.call(this, locale, options);
    };
    replacement.fast = true;
    Object.defineProperty(proto, name, { value: replacement, writable: true, configurable: true });
  };
  const valid = (d) => !Number.isNaN(d.getTime());
  wrap(Date.prototype, "toLocaleDateString", Intl.DateTimeFormat, (d, o) => asks(o, DATE) && valid(d));
  wrap(Date.prototype, "toLocaleTimeString", Intl.DateTimeFormat, (d, o) => asks(o, TIME) && valid(d));
  wrap(Date.prototype, "toLocaleString", Intl.DateTimeFormat, (d, o) => asks(o, [...DATE, ...TIME]) && valid(d));
  wrap(Number.prototype, "toLocaleString", Intl.NumberFormat, () => true);
}
