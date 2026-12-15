import { Github, Linkedin, Code, ExternalLink, Mail, BookOpen, PenTool } from 'lucide-react';
import profileData from '../data/profile.json';

const pc = profileData.contact || {};

const LINKS_LEFT = [
  { label: 'GitHub', url: pc.github ? `https://${pc.github}` : 'https://github.com/deepmehta04', icon: Github },
  { label: 'LinkedIn', url: pc.linkedin ? `https://${pc.linkedin}` : 'https://www.linkedin.com/in/deep-04-mehta/', icon: Linkedin },
  { label: 'Email', url: `mailto:${pc.email || 'dpmehta1211@gmail.com'}`, icon: Mail },
];

const LINKS_RIGHT = [
  { label: 'LeetCode', url: pc.leetcode ? `https://${pc.leetcode}` : 'https://leetcode.com/u/Deep04_Mehta/', icon: Code },
  { label: 'CodeChef', url: 'https://www.codechef.com/users/deep04_mehta', icon: ExternalLink },
  { label: 'Codeforces', url: 'https://codeforces.com/profile/dpmehta1211', icon: ExternalLink },
  { label: 'GeeksforGeeks', url: 'https://www.geeksforgeeks.org/profile/deep084?tab=activity', icon: ExternalLink },
  { label: 'Medium', url: 'https://medium.com/@dpmehta1211', icon: PenTool },
  { label: 'Hashnode', url: 'https://hashnode.com/@void0', icon: BookOpen },
];

export const FooterSection = () => (
  <footer className="border-t border-neutral-800 bg-neutral-950">
    <div className="max-w-7xl mx-auto px-4 sm:px-6 md:px-8 py-12">
      {/* Tech Stack & Architecture Note */}
      <div className="mb-8 pb-8 border-b border-neutral-800/60 space-y-3">
        <p className="text-xs text-neutral-600 font-mono uppercase tracking-wide">Tech Stack</p>
        <p className="text-sm text-neutral-400 max-w-3xl leading-relaxed">
          Built with React, Vite, Tailwind CSS, Express.js, PostgreSQL, and AI APIs.
          Designed with a systems-engineering approach: efficient data flow, minimal dependencies,
          backend-focused architecture, and real-time telemetry integration.
        </p>
      </div>

      {/* Main Footer Content */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 sm:gap-8 mb-8">
        <div>
          <p className="text-sm text-neutral-500">
            &copy; {new Date().getFullYear()} {profileData.name || 'Deep Mehta'}
          </p>
          <p className="text-xs text-neutral-600 mt-1">Backend • Distributed Systems • AI Engineering</p>
        </div>
        <div className="flex items-center gap-6">
          {LINKS_LEFT.map((link) => {
            const Icon = link.icon;
            return (
              <a
                key={link.label}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                title={link.label}
                className="text-neutral-500 hover:text-accent-400 transition-colors"
              >
                <Icon className="w-4 h-4" />
              </a>
            );
          })}
        </div>
      </div>

      {/* Coding Profiles */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="text-xs text-neutral-600 font-mono">Competitive Programming</span>
        {LINKS_RIGHT.map((link) => {
          const Icon = link.icon;
          return (
            <a
              key={link.label}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-neutral-500 hover:text-accent-400 transition-colors"
            >
              <Icon className="w-3.5 h-3.5" />
              {link.label}
            </a>
          );
        })}
      </div>
    </div>
  </footer>
);

export default FooterSection;
