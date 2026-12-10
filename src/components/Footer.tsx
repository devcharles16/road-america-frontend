// src/components/Footer.tsx
import { Link } from "react-router-dom";
import { Facebook, Instagram, MessageCircle } from "lucide-react";

const Footer = () => {
  return (
    <footer className="bg-footer-bg border-t border-footer-text/10 text-footer-text">
      <div className="mx-auto max-w-7xl px-4 py-10 grid gap-10 md:grid-cols-4">

        {/* Brand */}
        <div>
          <h3 className="text-lg font-semibold text-white">Road America Auto Transport</h3>
          <p className="mt-3 text-sm text-footer-text max-w-xs">
            Premium vehicle transport with clear communication, trusted carriers,
            and shipment status updates.
          </p>

          {/* Social Links */}
          <div className="mt-6 flex items-center gap-4">
            <a
              href="https://www.instagram.com/road_america_auto_transport/"
              target="_blank"
              rel="noopener noreferrer"
              className="group p-2 rounded-full bg-white/5 hover:bg-[#E1306C]/20 transition-all duration-300"
              aria-label="Instagram"
            >
              <Instagram className="w-5 h-5 text-footer-text group-hover:text-[#E1306C] transition-colors" />
            </a>
            <a
              href="https://www.facebook.com/roadamericatransport"
              target="_blank"
              rel="noopener noreferrer"
              className="group p-2 rounded-full bg-white/5 hover:bg-[#1877F2]/20 transition-all duration-300"
              aria-label="Facebook"
            >
              <Facebook className="w-5 h-5 text-footer-text group-hover:text-[#1877F2] transition-colors" />
            </a>
            <a
              href="https://wa.me/17546005772"
              target="_blank"
              rel="noopener noreferrer"
              className="group p-2 rounded-full bg-white/5 hover:bg-[#25D366]/20 transition-all duration-300"
              aria-label="WhatsApp"
            >
              <MessageCircle className="w-5 h-5 text-footer-text group-hover:text-[#25D366] transition-colors" />
            </a>
          </div>
        </div>

        {/* Navigation */}
        <div>
          <h4 className="text-sm font-semibold mb-3 text-white">Company</h4>
          <ul className="space-y-2 text-sm text-footer-text">
            <li><Link to="/about" className="hover:text-white">About</Link></li>
            <li><Link to="/business-auto-transport" className="hover:text-white">Business Auto Transport</Link></li>
            <li><Link to="/the-truth-about-auto-transport" className="hover:text-white">The Truth About Auto Transport</Link></li>
            <li><Link to="/blog" className="hover:text-white">Blog</Link></li>
            {/*
            <li><Link to="/contact" className="hover:text-white">Contact</Link></li>
            */}
          </ul>
        </div>

        {/* Services */}
        <div>
          <h4 className="text-sm font-semibold mb-3 text-white">Transport</h4>
          <ul className="space-y-2 text-sm text-footer-text">
            <li><Link to="/quote" className="hover:text-white">Get a Quote</Link></li>
            <li><Link to="/car-shipping-routes" className="hover:text-white">Car Shipping Routes</Link></li>
            <li><Link to="/track" className="hover:text-white">Track Shipment</Link></li>

            <li><Link to="/login" className="hover:text-white">Login</Link></li>

          </ul>
        </div>

        {/* Legal + Admin */}
        <div>
          <h4 className="text-sm font-semibold mb-3 text-white">Legal</h4>
          <ul className="space-y-2 text-sm text-footer-text">
            <li>
              <Link to="/privacy" className="hover:text-white">
                Privacy Policy
              </Link>
            </li>
            <li>
              <Link to="/terms" className="hover:text-white">
                Terms &amp; Conditions
              </Link>
            </li>
            <li>
              <Link to="/opt-in" className="hover:text-white">
                Opt In
              </Link>
            </li>

            <li>
              {/*
              <Link
                to="/admin/login"
                className="hover:text-brand-redSoft text-footer-text text-[11px] tracking-wide"
              >
                Admin Login
              </Link>
              */}
            </li>
          </ul>
        </div>
      </div>

      {/* Bottom bar */}
      <div className="border-t border-footer-text/10 py-4 text-center text-[11px] text-footer-text">
        © {new Date().getFullYear()} Road America Auto Transport. All rights reserved.
        <br />
        Road America Auto Transport is a brand of{" "}
        <a
          href="https://adcharlestrading.com"
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-white"
        >
          A&amp;D Charles Trading Company LLC
        </a>
        .
      </div>
    </footer>
  );
};

export default Footer;
