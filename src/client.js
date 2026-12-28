export function mount(app) {
  const $ = (s) => document.querySelector(s);
  const name = Object.keys(app)
    .find((k) => k.endsWith("Spec") && app["open" + k.slice(0, -4)])
    ?.slice(0, -4);
  if (!name) {
    $("h1").textContent = "No document in this module";
    return;
  }
  const spec = app[name + "Spec"];
  const hasHelpers = (...keys) =>
    keys.every((key) => typeof app[key] === "function");
  const issue =
    name === "Issue" &&
    spec.title === "lww" &&
    spec.status === "lww" &&
    spec.votes === "counter" &&
    spec.labels === "orSet" &&
    spec.assignee === "mvRegister" &&
    hasHelpers("rename", "move", "vote", "label", "unlabel", "assign", "display");
  const cart =
    name === "Cart" &&
    spec.coupon === "lww" &&
    spec.quantities === "counter" &&
    spec.items === "orSet" &&
    hasHelpers("discount", "increase", "addItem", "removeItem");
  const open = app["open" + name],
    peers = ["A", "B"].map((id) => ({ id, db: open(id), online: true }));
  const [a, b] = peers;
  if (issue) {
    for (const op of [
      app.rename("Ship offline mode"),
      app.move("In progress"),
      app.label("Design"),
      app.label("Mobile"),
    ])
      a.db.apply(op);
  } else {
    $("h1").textContent = "Shared " + name.toLowerCase();
    if (cart) {
      $("#hint").textContent =
        "Edit the coupon or add an item and press Enter to save. Select an item to remove it.";
      a.db.apply(app.discount("WELCOME"));
      a.db.apply(app.addItem("Apples"));
    } else $("#hint").textContent = "Enter a JSON operation and press Enter.";
  }
  function sync() {
    if (a.online && b.online) {
      const left = a.db.history(),
        right = b.db.history();
      a.db.receive(right);
      b.db.receive(left);
    }
    const equal = JSON.stringify(a.db.read()) === JSON.stringify(b.db.read());
    $(".bar").dataset.state = equal ? "converged" : "diverged";
    $(".bar b").textContent = equal
      ? "✓   Replicas converged"
      : "↯   Replicas diverged";
    $(".bar code").textContent =
      (a.online && b.online ? "Connected" : "Partitioned") +
      "   /   " +
      (equal ? "Identical snapshots" : "Independent edits");
    for (const peer of peers) render(peer);
  }
  function render({ el, db, online }) {
    const find = (s) => el.querySelector(s),
      state = db.read();
    el.dataset.snapshot = JSON.stringify(state);
    const toggle = find("section button");
    toggle.textContent = online ? "●  Online" : "●  Offline";
    toggle.classList.toggle("off", !online);
    toggle.setAttribute("aria-pressed", String(!online));
    find("footer span").textContent = db.history().length + " operations";
    if (!issue && !cart) {
      find("pre").textContent = JSON.stringify(state, null, 2);
      return;
    }
    const title = find(".title");
    title.defaultValue = issue ? state.title : state.coupon;
    if (!title.hasAttribute("data-draft")) title.value = title.defaultValue;
    find("strong").textContent = issue ? state.votes : state.quantities;
    find(".tags").replaceChildren(
      ...(issue ? state.labels : state.items).map((label) => {
        const button = document.createElement("button");
        button.textContent = label + " ×";
        button.setAttribute("aria-label", (issue ? "Remove label " : "Remove item ") + label);
        button.onclick = () => {
          db.apply(issue ? app.unlabel(label) : app.removeItem(label));
          sync();
        };
        return button;
      }),
    );
    if (issue) find(".who").textContent = app.display(state.assignee);
  }
  for (const peer of peers) {
    const { id, db } = peer,
      el = (peer.el = document.createElement("article"));
    $("#panes").append(el);
    el.innerHTML = `<section><div class="row"><i>${id}</i><b>Client ${id}</b></div><button aria-label="Toggle offline"></button></section>
 <div class="content"><em>${issue ? "SV-128 &nbsp; / &nbsp; In progress" : cart ? "Shared coupon" : "JSON operation"}</em>
 <input class="title" aria-label="${issue ? "Title" : cart ? "Coupon" : "JSON operation"}">
 ${
   issue || cart
     ? `<div class="row metric"><b>${issue ? "Votes" : "Quantity"}<span class="mode">PN-counter</span></b><div class="row"><strong></strong><button class="plus">+1</button><button class="plus">+3</button></div></div>
 <div class="row metric"><b>${issue ? "Labels" : "Items"}<span class="mode">OR-set</span></b><div class="tools"><div class="tags"></div><input aria-label="${issue ? "Add label" : "Add item"}" placeholder="+ Add" class="tag"></div></div>
 ${issue ? '<div class="row metric"><b>Assignee<span class="mode">MV-register</span></b><div class="row"><span class="who"></span><button class="assign">Assign me</button></div></div>' : ""}`
     : "<pre></pre>"
 }</div>
 <footer><small>Local op log</small><span></span></footer>`;
    const find = (s) => el.querySelector(s);
    find("section button").onclick = () => {
      peer.online = !peer.online;
      sync();
    };
    function apply(op) {
      db.apply(op);
      sync();
    }
    find(".title").onkeydown = (e) => {
      if (e.key === "Enter") {
        const input = e.target;
        try {
          db.apply(
            issue
              ? app.rename(input.value)
              : cart
                ? app.discount(input.value)
                : JSON.parse(input.value),
          );
          input.removeAttribute("data-draft");
          sync();
          input.blur();
        } catch {
          input.setCustomValidity("Invalid operation");
          input.reportValidity();
        }
      }
    };
    find(".title").oninput = ({ target }) => {
      target.setCustomValidity("");
      target.toggleAttribute("data-draft", target.value !== target.defaultValue);
    };
    if (issue || cart) {
      el.querySelectorAll(".plus").forEach(
        (btn) =>
          (btn.onclick = () =>
            apply((issue ? app.vote : app.increase)(Number(btn.textContent)))),
      );
      find(".tag").onkeydown = (e) => {
        if (e.key === "Enter" && e.target.value.trim()) {
          apply((issue ? app.label : app.addItem)(e.target.value.trim()));
          e.target.value = "";
          e.target.blur();
        }
      };
      if (issue)
        find(".assign").onclick = () =>
          apply(app.assign(id === "A" ? "Ada" : "Ben"));
    }
  }
  $("#heal").onclick = () => {
    a.online = b.online = true;
    sync();
  };
  sync();
}
