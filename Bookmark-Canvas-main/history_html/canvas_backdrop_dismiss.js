(function (root) {
    'use strict';

    // Require the entire pointer gesture to stay on the backdrop so selecting
    // text or dragging a control out of a panel never closes it accidentally.
    root.bindCanvasBackdropDismiss = function (overlay, dismiss) {
        if (!overlay || typeof dismiss !== 'function') return;
        let pointerId = null;
        let releasedOnBackdrop = false;
        overlay.addEventListener('pointerdown', event => {
            pointerId = event.target === overlay && event.button === 0 ? event.pointerId : null;
            releasedOnBackdrop = false;
        });
        overlay.addEventListener('pointerup', event => {
            releasedOnBackdrop = pointerId !== null && event.pointerId === pointerId && event.target === overlay;
            pointerId = null;
        });
        overlay.addEventListener('pointercancel', () => { pointerId = null; releasedOnBackdrop = false; });
        overlay.addEventListener('click', event => {
            const shouldDismiss = releasedOnBackdrop && event.target === overlay;
            releasedOnBackdrop = false;
            if (!shouldDismiss) return;
            event.preventDefault();
            event.stopPropagation();
            dismiss();
        });
    };
})(window);
