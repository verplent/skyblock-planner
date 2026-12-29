// Typing anywhere in the planner goes to the search bar, and Ctrl + F opens it.
(() => {
  const query = document.getElementById('v7query');
  const NO_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'radio', 'range', 'reset', 'submit']);

  // A list picks its entries by their letters, so it keeps what is typed too.
  const takesText = (element) => Boolean(element?.closest?.('textarea, select, [contenteditable]')) ||
    (element?.localName === 'input' && !NO_TEXT.has(element.type));

  // Selects what was searched for before, so that typing starts a new search.
  function openSearch() {
    if (!v7Dialog.classList.contains('hidden')) v7Close();
    document.getElementById('settings').open = false;
    query.focus();
    query.select();
    if (query.value) query.dispatchEvent(new Event('input', { bubbles: true })); // Shows its matches again.
  }

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    const altGr = event.getModifierState('AltGraph');
    if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === 'f') {
      event.preventDefault(); // The browser would open its own search.
      openSearch();
      return;
    }
    if ((event.ctrlKey || event.altKey || event.metaKey) && !altGr) return;
    // Space scrolls the page and presses buttons. The first half of a letter like ê is "Dead".
    if (event.key === ' ' || ([...event.key].length !== 1 && event.key !== 'Dead')) return;
    // The letter itself then lands in the search bar, because that has the focus by then.
    if (!takesText(event.target)) openSearch();
  });

  // Minecraft can't name every key before its letter arrives, such as ö.
  document.addEventListener('keypress', (event) => {
    if (event.defaultPrevented || event.charCode <= 32 || event.ctrlKey !== event.altKey || event.metaKey || takesText(event.target)) return;
    event.preventDefault();
    openSearch();
    document.execCommand('insertText', false, String.fromCodePoint(event.charCode));
  });
})();
