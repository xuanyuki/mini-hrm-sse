const container = document.getElementById("app");

window.__hmrState = window.__hmrState || { count: 0 };
const _state = window.__hmrState;

function render() {
  if (container.innerHTML !== "") return;
  container.innerHTML = `
    <p style="font-size: 48px; font-weight: bold; color: #4f46e5;">
      <span id="count-display">${_state.count}</span>
    </p>
    <button id="btn-inc" style="
      font-size: 20px;
      padding: 10px 32px;
      border: none;
      border-radius: 8px;
      background: #4f46e5;
      color: white;
      cursor: pointer;
    ">+1</button>
  `;
  document.getElementById("btn-inc").addEventListener("click", () => {
    _state.count += 1;
    document.getElementById("count-display").textContent = _state.count;
  });
}

function updateUI(newMod) {
  container.innerHTML = "";
  newMod.render();
}

render();

hmr.accept("/counter.js", updateUI);

export { _state, render, updateUI };
