document.addEventListener('DOMContentLoaded', function() {
    const sidebar = document.querySelector('.admin-sidebar');
    const togglers = document.querySelectorAll('.sidebar-toggler');
    const mainContent = document.querySelector('.admin-main');

    if (sidebar && togglers.length > 0) {
        togglers.forEach(toggler => {
            toggler.addEventListener('click', function(e) {
                e.stopPropagation();
                sidebar.classList.toggle('active');
            });
        });

        // Close sidebar when clicking outside (on main content) on mobile
        if (mainContent) {
            mainContent.addEventListener('click', function() {
                if (window.innerWidth < 992 && sidebar.classList.contains('active')) {
                    sidebar.classList.remove('active');
                }
            });
        }
    }
});
