// assets/js/main.js

document.addEventListener('DOMContentLoaded', () => {
    // 1. Initialize Sticky Navbar
    initNavbar();

    // 4. Initialize Booking Form (if exists)
    const bookingForm = document.getElementById('booking-form');
    if (bookingForm) {
        initBookingForm();
    }

    // 5. Global Form Loading States
    initGlobalLoaders();

});

function initGlobalLoaders() {
    // Select forms that need loading states
    const forms = document.querySelectorAll('form[data-loading]');
    
    forms.forEach(form => {
        form.addEventListener('submit', function(e) {
            if (form.checkValidity()) {
                const submitBtn = form.querySelector('button[type="submit"]');
                const loadingText = form.dataset.loadingText || 'Processing...';
                
                showLoading(loadingText);
                
                if (submitBtn) {
                    submitBtn.disabled = true;
                    const originalContent = submitBtn.innerHTML;
                    submitBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span> ${loadingText}`;
                }
            }
        });
    });
}

function showLoading(text = 'Processing...') {
    const overlay = document.getElementById('loading-overlay');
    if (overlay) {
        const textEl = overlay.querySelector('.loader-text');
        if (textEl) textEl.textContent = text;
        overlay.style.display = 'flex';
    }
}

function hideLoading() {
    const overlay = document.getElementById('loading-overlay');
    if (overlay) overlay.style.display = 'none';
}

// --- Navbar Transition ---
function initNavbar() {
    const navbar = document.querySelector('.navbar-custom');
    if (!navbar) return;

    // If not on homepage, always solid
    if (!navbar.classList.contains('transparent')) return;

    window.addEventListener('scroll', () => {
        if (window.scrollY > 50) {
            navbar.classList.add('solid');
            navbar.classList.remove('transparent');
        } else {
            navbar.classList.add('transparent');
            navbar.classList.remove('solid');
        }
    });

    const navbarCollapse = document.getElementById('navbarNav');
    if (navbarCollapse) {
        navbarCollapse.addEventListener('show.bs.collapse', () => {
            navbar.classList.add('navbar-expanded');
        });
        navbarCollapse.addEventListener('hide.bs.collapse', () => {
            navbar.classList.remove('navbar-expanded');
        });
    }
}

// --- Render Cards ---
function createVehicleCard(vehicle) {
    let badgeHtml = '';
    if (vehicle.status === 'Available') badgeHtml = `<span class="badge badge-available position-absolute m-3">Available</span>`;
    else if (vehicle.status === 'Sold Out') badgeHtml = `<span class="badge badge-soldout position-absolute m-3">Sold Out</span>`;

    return `
        <div class="col-md-6 col-lg-4 mb-4">
            <div class="card premium-card h-100">
                ${badgeHtml}
                <img src="${vehicle.image}" class="card-img-top card-img-top-cover" alt="${vehicle.name}">
                <div class="card-body d-flex flex-column">
                    <div class="d-flex justify-content-between align-items-center mb-2">
                        <h5 class="card-title mb-0">${vehicle.name}</h5>
                        <small class="badge bg-light text-dark">${vehicle.brand || 'Premium'}</small>
                    </div>
                    <p class="text-muted small mb-3">
                        <i class="fas fa-tag me-1"></i> ${vehicle.type} | 
                        <i class="fas fa-cogs me-1"></i> ${vehicle.transmission || 'Manual'}
                    </p>
                    <div class="mt-auto d-flex justify-content-between align-items-center">
                        <h4 class="text-primary-custom mb-0">₹${vehicle.daily_rate}<small class="text-muted fs-6">/day</small></h4>
                        <a href="/vehicle-details?id=${vehicle.id}" class="btn btn-outline-custom btn-sm">View Details</a>
                    </div>
                </div>
            </div>
        </div>
    `;
}

// --- Home Page: Featured Vehicles ---
function renderFeaturedFleet() {
    const container = document.getElementById('featured-fleet');
    const featured = window.VehiclesData.filter(v => v.featured);

    let html = '';
    featured.slice(0, 3).forEach(v => {
        html += createVehicleCard(v);
    });
    container.innerHTML = html;
}

// --- Vehicles Page: Grid & Filters ---
function renderVehiclesGrid(data) {
    const container = document.getElementById('vehicles-grid');
    if (!container) return;

    if (data.length === 0) {
        container.innerHTML = `<div class="col-12 text-center py-5"><h5 class="text-muted">No vehicles found matching your criteria.</h5></div>`;
        return;
    }

    let html = '';
    data.forEach(v => {
        html += createVehicleCard(v);
    });
    container.innerHTML = html;
}

function initFilters() {
    const filterBtn = document.getElementById('apply-filters');
    const clearBtn = document.getElementById('clear-filters');
    if (!filterBtn) return;

    filterBtn.addEventListener('click', () => {
        const category = document.getElementById('filter-category').value;
        const brand = document.getElementById('filter-brand').value;
        const transmission = document.getElementById('filter-transmission').value;

        const filtered = window.VehiclesData.filter(v => {
            let match = true;
            if (category && v.type !== category) match = false;
            if (brand && v.brand !== brand) match = false;
            if (transmission && v.transmission !== transmission) match = false;
            return match;
        });

        renderVehiclesGrid(filtered);
    });

    clearBtn.addEventListener('click', () => {
        document.getElementById('filter-category').value = '';
        document.getElementById('filter-brand').value = '';
        document.getElementById('filter-transmission').value = '';
        renderVehiclesGrid(window.VehiclesData);
    });
}

// --- Vehicle Details Page ---
function renderVehicleDetails() {
    const urlParams = new URLSearchParams(window.location.search);
    const id = parseInt(urlParams.get('id'));
    const vehicle = window.VehiclesData.find(v => v.id === id);

    if (!vehicle) {
        document.getElementById('vehicle-details-container').innerHTML = '<h2 class="text-center py-5">Vehicle Not Found</h2>';
        return;
    }

    // Populate data
    document.getElementById('vd-name').textContent = vehicle.name;
    document.getElementById('vd-brand').textContent = vehicle.brand;
    document.getElementById('vd-daily-rate').textContent = '₹' + vehicle.daily_rate;
    document.getElementById('vd-hourly-rate').textContent = '₹' + vehicle.hourly_rate;
    document.getElementById('vd-main-img').src = vehicle.image;

    // Specs
    const specsList = document.getElementById('vd-specs');
    specsList.innerHTML = `
        <div class="col-6 mb-3"><strong>Type:</strong> <br>${vehicle.type}</div>
        <div class="col-6 mb-3"><strong>Transmission:</strong> <br>${vehicle.transmission}</div>
        <div class="col-6 mb-3"><strong>Fuel Type:</strong> <br>${vehicle.specs.fuel_type}</div>
        <div class="col-6 mb-3"><strong>Mileage:</strong> <br>${vehicle.specs.mileage}</div>
    `;

    // Features
    const featuresList = document.getElementById('vd-features');
    vehicle.features.forEach(f => {
        featuresList.innerHTML += `<li class="mb-2"><i class="fas fa-check-circle text-success me-2"></i>${f}</li>`;
    });

    // Book Button
    const btn = document.getElementById('vd-book-btn');
    if (vehicle.status === 'Available') {
        btn.href = `/booking?vehicle_id=${vehicle.id}`;
    } else {
        btn.classList.add('disabled');
        btn.textContent = 'Sold Out';
    }
}

function setupPaymentModal(bookingForm, finalizeBookingSubmit) {
    const payModalEl = document.getElementById('payment-modal');
    if (!payModalEl || !bookingForm || typeof bootstrap === 'undefined') return;

    const cfg = window.__BOOKING_PAYMENT__ || { razorpayEnabled: false, razorpayKeyId: '' };
    const payHint = document.getElementById('payment-config-hint');
    if (payHint) {
        payHint.textContent = cfg.razorpayEnabled
            ? 'Checkout opens in Razorpay. Your booking is submitted only after payment succeeds and we verify it on our server.'
            : 'UPI, card, and net banking require Razorpay (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server .env). Until then, use pay at pickup.';
    }

    function clearOnlinePaymentFields() {
        ['field-rzp-order', 'field-rzp-pay', 'field-rzp-sig'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
    }

    function syncPayCardStyles() {
        document.querySelectorAll('[data-pay-card]').forEach((card) => {
            const input = card.querySelector('input[name="pay-method"]');
            card.classList.toggle('active', !!(input && input.checked));
        });
    }

    document.querySelectorAll('input[name="pay-method"]').forEach((r) => {
        r.addEventListener('change', () => {
            clearOnlinePaymentFields();
            syncPayCardStyles();
        });
    });
    syncPayCardStyles();

    function hidePayError() {
        const err = document.getElementById('payment-modal-error');
        if (err) {
            err.classList.add('d-none');
            err.textContent = '';
        }
    }

    function showPayError(msg) {
        const err = document.getElementById('payment-modal-error');
        if (err) {
            err.textContent = msg;
            err.classList.remove('d-none');
        }
    }

    function setPayConfirmLoading(on) {
        const btn = document.getElementById('payment-confirm-btn');
        const spin = document.getElementById('payment-confirm-spinner');
        if (btn) btn.disabled = on;
        if (spin) spin.classList.toggle('d-none', !on);
    }

    function loadRazorpayScript() {
        return new Promise((resolve, reject) => {
            if (window.Razorpay) {
                resolve();
                return;
            }
            const s = document.createElement('script');
            s.src = 'https://checkout.razorpay.com/v1/checkout.js';
            s.onload = () => resolve();
            s.onerror = () => reject(new Error('Could not load payment SDK'));
            document.body.appendChild(s);
        });
    }

    const confirmBtn = document.getElementById('payment-confirm-btn');
    if (!confirmBtn) return;

    confirmBtn.addEventListener('click', async () => {
        const selected = document.querySelector('input[name="pay-method"]:checked');
        if (!selected) {
            showPayError('Please choose how you want to pay.');
            return;
        }

        const method = selected.value;
        const pm = document.getElementById('field-payment-method');
        if (pm) pm.value = method;
        hidePayError();

        if (method === 'cash_pickup' || method === 'pickup_cash' || method === 'pickup_pos') {
            clearOnlinePaymentFields();
            bootstrap.Modal.getInstance(payModalEl)?.hide();
            finalizeBookingSubmit();
            return;
        }

        const totalRupee = parseFloat(document.getElementById('form-total-amount')?.value || '0');
        const amountPaise = Math.max(100, Math.round(totalRupee * 100));

        if (cfg.razorpayEnabled) {
            setPayConfirmLoading(true);
            try {
                const vehicle_id = bookingForm.querySelector('[name="vehicle_id"]')?.value;
                const pickup_date = document.getElementById('form-pickup-date')?.value;
                const return_date = document.getElementById('form-return-date')?.value;
                const addons = Array.from(document.querySelectorAll('.addon-checkbox:checked')).map(cb => cb.value);

                const payload = { 
                    vehicle_id, 
                    pickup_date, 
                    return_date, 
                    addons 
                };

                const res = await fetch('/booking/razorpay-order', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw new Error(data.error || `Server Error: ${res.status}`);
                }
                await loadRazorpayScript();
                setPayConfirmLoading(false);

                const nameInput = bookingForm.querySelector('[name="name"]');
                const emailInput = bookingForm.querySelector('[name="email"]');
                const phoneInput = bookingForm.querySelector('[name="phone"]');

                const options = {
                    key: data.key_id,
                    amount: String(data.amount),
                    currency: data.currency || 'INR',
                    name: 'Rental Bike',
                    description: 'Vehicle rental booking',
                    order_id: data.order_id,
                    handler(response) {
                        const payField = document.getElementById('field-rzp-pay');
                        const ordField = document.getElementById('field-rzp-order');
                        const sigField = document.getElementById('field-rzp-sig');
                        if (payField) payField.value = response.razorpay_payment_id;
                        if (ordField) ordField.value = response.razorpay_order_id;
                        if (sigField) sigField.value = response.razorpay_signature;
                        bootstrap.Modal.getInstance(payModalEl)?.hide();
                        finalizeBookingSubmit();
                    },
                    prefill: {
                        name: nameInput ? nameInput.value : '',
                        email: emailInput ? emailInput.value : '',
                        contact: phoneInput ? phoneInput.value : ''
                    },
                    theme: { color: '#f39c12' },
                    modal: {
                        ondismiss() {
                            setPayConfirmLoading(false);
                        }
                    }
                };

                const rzp = new window.Razorpay(options);
                rzp.on('payment.failed', () => {
                    showPayError('Payment failed or was cancelled. Try again or choose pay at pickup.');
                });
                rzp.open();
            } catch (e) {
                setPayConfirmLoading(false);
                showPayError(e.message || 'Could not start payment');
            }
            return;
        }

        showPayError(
            'Online payment is not available. Add Razorpay keys to the server environment, or choose pay at pickup.'
        );
    });
}

// --- Booking Page Logic ---
function initBookingForm() {
    const bookingForm = document.getElementById('booking-form');
    const submitButton = document.getElementById('booking-submit-btn');
    let isSubmitting = false;
    let allowNativeSubmit = false;

    function finalizeBookingSubmit() {
        allowNativeSubmit = true;
        bookingForm.requestSubmit();
    }

    if (bookingForm && submitButton) {
        bookingForm.addEventListener('submit', (e) => {
            if (!allowNativeSubmit) {
                e.preventDefault();
                if (!bookingForm.checkValidity()) {
                    bookingForm.reportValidity();
                    return;
                }
                
                const selectedMethod = document.querySelector('input[name="pay-method"]:checked')?.value || 'pickup_cash';
                const pmField = document.getElementById('field-payment-method');
                if (pmField) pmField.value = selectedMethod;

                if (selectedMethod === 'razorpay') {
                    // Show payment modal for online payment
                    const totalText = document.getElementById('bs-total')?.textContent || '₹0';
                    const modalTotal = document.getElementById('modal-total-display');
                    if (modalTotal) modalTotal.textContent = totalText;
                    
                    const payModal = new bootstrap.Modal(document.getElementById('payment-modal'));
                    payModal.show();
                } else {
                    // Directly submit for pay at pickup
                    finalizeBookingSubmit();
                }
                return;
            }

            // Guard against rapid repeated submits that can create duplicate bookings.
            if (isSubmitting) {
                e.preventDefault();
                return;
            }
            isSubmitting = true;

            const labelEl = submitButton.querySelector('.submit-label');
            const spinnerEl = submitButton.querySelector('.submit-spinner');
            const loadingText = submitButton.dataset.loadingText || 'Processing...';

            submitButton.disabled = true;
            submitButton.setAttribute('aria-busy', 'true');

            if (labelEl) labelEl.textContent = loadingText;
            if (spinnerEl) spinnerEl.classList.remove('d-none');
        });
    }

    if (bookingForm) {
        setupPaymentModal(bookingForm, finalizeBookingSubmit);
        
        // Handle payment method card clicks
        document.querySelectorAll('[data-pay-card]').forEach(card => {
            card.addEventListener('click', () => {
                if (card.classList.contains('disabled')) return;
                
                const radio = card.querySelector('input[type="radio"]');
                if (radio) {
                    radio.checked = true;
                    // Trigger change event to sync styles via setupPaymentModal's listener
                    radio.dispatchEvent(new Event('change'));
                }
            });
        });
    }

    const urlParams = new URLSearchParams(window.location.search);
    const id = parseInt(urlParams.get('vehicle_id') || urlParams.get('id'));
    const vehicle = window.vehicleData || (window.VehiclesData && window.VehiclesData.find(v => v.id === id));

    if (!vehicle) return;

    const vehicleNameEl = document.getElementById('bs-vehicle-name');
    const rateEl = document.getElementById('bs-rate');
    const brandEl = document.getElementById('bs-brand');
    const typeEl = document.getElementById('bs-type');
    const hourlyRateEl = document.getElementById('bs-hourly-rate');
    const statusEl = document.getElementById('bs-status');

    if (vehicleNameEl) vehicleNameEl.textContent = vehicle.name || 'Vehicle';
    if (rateEl) rateEl.textContent = `₹${vehicle.price_per_day || vehicle.daily_rate} / day`;
    if (brandEl) brandEl.textContent = vehicle.brand || 'N/A';
    if (typeEl) typeEl.textContent = vehicle.type || 'N/A';
    if (hourlyRateEl) hourlyRateEl.textContent = `₹${vehicle.hourly_rate || 0} / hr`;
    if (statusEl) {
        statusEl.textContent = (vehicle.status || 'Available').toUpperCase();
        statusEl.className = `badge ${vehicle.status === 'available' || vehicle.status === 'Available' ? 'bg-success' : 'bg-warning'} small`;
    }

    // Extract dates from URL
    const pickupDateStr = urlParams.get('pickup_date');
    const returnDateStr = urlParams.get('return_date');

    if (pickupDateStr) {
        document.getElementById('bs-pickup-date').textContent = new Date(pickupDateStr).toLocaleString();
        document.getElementById('form-pickup-date').value = pickupDateStr;
    }
    if (returnDateStr) {
        document.getElementById('bs-return-date').textContent = new Date(returnDateStr).toLocaleString();
        document.getElementById('form-return-date').value = returnDateStr;
    }

    // Addons
    const addonsContainer = document.getElementById('addons-container');
    if (addonsContainer && window.AddonsData) {
        addonsContainer.innerHTML = '';
        window.AddonsData.slice(0, 4).forEach(addon => {
            addonsContainer.innerHTML += `
                <div class="form-check mb-2">
                    <input class="form-check-input addon-checkbox" type="checkbox" name="addons" value="${addon.name}" data-price="${addon.price}" id="${addon.id}">
                    <label class="form-check-label d-flex justify-content-between w-100" for="${addon.id}">
                        <span><i class="fas ${addon.icon} text-muted me-2"></i>${addon.name}</span>
                        <span>+₹${addon.price}</span>
                    </label>
                </div>
            `;
        });
    }

    // Calculate totals
    const baseFareEl = document.getElementById('bs-base-fare');
    const taxesEl = document.getElementById('bs-taxes');
    const totalEl = document.getElementById('bs-total');

    function calculateTotal() {
        let days = 1;
        if (pickupDateStr && returnDateStr) {
            const start = new Date(pickupDateStr);
            const end = new Date(returnDateStr);
            const diffTime = Math.abs(end - start);
            days = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            if (days <= 0) days = 1;
        }

        let basePrice = (vehicle.price_per_day || vehicle.daily_rate) * days;
        let addonsTotal = 0;
        document.querySelectorAll('.addon-checkbox:checked').forEach(cb => {
            addonsTotal += (parseInt(cb.dataset.price || 0) * days);
        });

        const subtotal = basePrice + addonsTotal;
        const taxes = Math.round(subtotal * 0.10);
        const secDeposit = 1000;
        const total = subtotal + taxes + secDeposit;

        if (baseFareEl) baseFareEl.textContent = `₹${basePrice}`;
        if (taxesEl) {
            taxesEl.textContent = `₹${taxes}`;
            taxesEl.parentElement.classList.remove('d-none');
        }
        const addonsEl = document.getElementById('bs-addons');
        if (addonsEl) addonsEl.textContent = `₹${addonsTotal}`;
        if (totalEl) totalEl.textContent = `₹${total}`;

        // Update hidden inputs for real form submission
        const hiddenBase = document.getElementById('form-base-amount');
        const hiddenTax = document.getElementById('form-tax-amount');
        const hiddenTotal = document.getElementById('form-total-amount');
        if (hiddenBase) hiddenBase.value = subtotal;
        if (hiddenTax) hiddenTax.value = taxes;
        if (hiddenTotal) hiddenTotal.value = total;
    }

    document.querySelectorAll('.addon-checkbox').forEach(cb => {
        cb.addEventListener('change', calculateTotal);
    });

    calculateTotal(); // init
}

