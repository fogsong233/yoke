export function decode(value) {
  const { url, id, token } = JSON.parse(value);
  if (![url, id, token].every((part) => typeof part === "string" && part.trim()))
    throw Error("Invalid pairing code");
  return { url, id, token };
}

export function selectMode(form) {
  for (const field of form.querySelectorAll("fieldset"))
    field.disabled = field.hidden = field.id !== form.elements.mode.value;
  const disabled = form.elements.mode.value === "local" && !form.elements.execute.checked;
  form.elements.desktop.disabled = disabled;
  form.querySelector("#allow").hidden = disabled;
}

export function request(form) {
  const data = new FormData(form);
  if (data.get("mode") === "local")
    return {
      mode: "local",
      execute: data.has("execute"),
      desktop: data.has("desktop"),
      username: data.get("username"),
      password: data.get("password"),
    };
  return {
    mode: "join",
    url: data.get("url"),
    id: data.get("id"),
    token: data.get("token"),
    desktop: data.has("desktop"),
  };
}
